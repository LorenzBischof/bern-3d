// What to run on a machine with a GPU before pushing: the working tree against the commit it
// started from, both built and served here, for what CI can't tell in software rendering.
//
//   node tools/gpu-check.mjs [--base=REF] [--out=DIR] [--only=smoke,shots,speed,memory]
//
// smoke: tools/smoke.mjs on the GPU. shots: pictures of the views in SHOTS, before and after, and
// what differs. speed: the GPU's and JavaScript's time for a frame in the views in SPOTS, a flight
// between them with tiles arriving, a pan (PAN) with its tiles arriving and again with them in, and the
// cold start, the two versions by turns. memory: what is held after each of three laps round SPOTS,
// which should not go on growing.
//
// The base is by default where this branch left origin/main (as last fetched). It exits 1 when
// smoke fails, when the page logs errors or WebGL complaints the base doesn't or a view doesn't
// finish loading that does in the base, and when something is more than FAIL slower. Slower by more than WARN is a warning, and so are a shader compiled only
// once the camera moves and memory that grows with each lap where the base's doesn't. Different pictures never fail: look at them.
//
// Both sides are measured ROUNDS times; what looks slower is measured as often again, and only
// counts if it stays beyond the spread of the runs. Draw calls, triangles and bytes are CI's.
// Needs a GPU, Node 22, npm ci, and Chrome ($CHROME, else google-chrome or chromium from the PATH).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
  symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, loadavg, cpus } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, rendererOf, serve } from './chrome.mjs';
import { grows, laps } from './laps.mjs';
import { options } from './options.mjs';
import { waitLoaded } from './readiness.mjs';

const FAIL = 1.25, WARN = 1.1, ROUNDS = 3;
const STILL = 'weather=none&transit=off&hold';
const SHOTS = {
  start: `time=12:00&${STILL}`,
  street: `cam=1330,60,290,1140,10,345&time=12:00&${STILL}`,
  nydegg: `cam=1700,110,600,1370,-20,330&time=17:00&${STILL}`,
  tracks: `cam=1750,110,-1750,1375,0,-1640&time=12:00&${STILL}`,
  night: `cam=-4003,30,206,-3950,17,226&time=23:00&${STILL}`,
  above: `cam=600,4000,3600,600,0,-600&time=12:00&${STILL}`,
};
// eye, then the point looked at; the flight goes from each to the next
const SPOTS = {
  'old town': [1900, 360, -700, 960, 78, 52],
  'street': [1330, 60, 290, 1140, 10, 345],
  'Wankdorf': [2500, 200, -3000, 1900, 0, -2400],
  'above': [600, 4000, 3600, 600, 0, -600],
};
// over the old town and out of it, sideways by 1.3 times the view's width
const PAN = [[1330, 260, 1090, 1140, 0, 445], [2850, 260, 640, 2660, 0, -5]];
const LIVE = 'time=12:00&weather=none', RAIN = 'time=21:00&weather=rain';
const PARTS = ['smoke', 'shots', 'speed', 'memory'];

const { files, fail, base: baseRef, out: outDir, only: onlyParts } = options('gpu-check.mjs [--base=REF] [--out=DIR] [--only=smoke,shots,speed,memory]');
const only = onlyParts?.split(',') ?? PARTS, unknown = [...files, ...only.filter((p) => !PARTS.includes(p))];
if (unknown.length) fail(`unknown: ${unknown.join(' ')}`);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cache = join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'bern-3d/gpu-check');
const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 28 }).trim();
const stop = (why) => { console.error(why); process.exit(2); };
const began = Date.now();
const say = (text) => console.log(`[${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s] ${text}`);

// ---- before anything that takes long ------------------------------------------------------------

if (!existsSync(join(root, 'node_modules/.bin/esbuild'))) stop(`Run npm ci in ${root} first`);
if (!existsSync(join(root, 'tiles/made/index.json'))) stop('No tiles/made/ here: get it or make it first (docs/development.md, "Building")');
const inPath = (bin) => (process.env.PATH ?? '').split(delimiter).some((dir) => existsSync(join(dir, bin)));
process.env.CHROME ??= ['google-chrome', 'chromium'].find(inPath) ?? stop('No Chrome in the PATH: name it in $CHROME, or run in nix develop');

mkdirSync(cache, { recursive: true });
// on the cache's disk, so that the tiles can be linked rather than copied
const work = mkdtempSync(join(cache, 'run-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));

// The working tree as it is, with files not added yet, as a git tree; the index stays as it was.
function workingTree() {
  const index = join(work, 'index'), env = { ...process.env, GIT_INDEX_FILE: index };
  copyFileSync(resolve(root, git('rev-parse', '--git-path', 'index')), index);
  execFileSync('git', ['add', '-A'], { cwd: root, env });
  return execFileSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' }).trim();
}
let baseCommit;
try {
  baseCommit = baseRef ? git('rev-parse', '--verify', `${baseRef}^{commit}`) : git('merge-base', 'HEAD', 'origin/main');
} catch { stop('No such base: name a commit with --base=REF, or git fetch origin'); }
const trees = { base: git('rev-parse', `${baseCommit}^{tree}`), change: workingTree() };
const SITE_FILES = ['build', 'viewer', 'tiles', 'package.json', 'package-lock.json'];
const changed = git('diff', '--name-only', trees.base, trees.change, '--', ...SITE_FILES).split('\n').filter(Boolean);
console.log(`base: ${git('log', '-1', '--format=%h %s', baseCommit)}\nchange: ${changed.length} of the site's files differ`);
if (!changed.length) {
  console.log('The site is the same as the base\'s: nothing to check.');
  process.exit(0);
}

const chrome = await launch({ width: 1600, height: 900, gpu: true });
const { send, on, evaluate, errors } = chrome;
const { name: renderer, software } = await rendererOf(evaluate);
if (software) {
  stop(`No GPU here (Chrome draws with ${renderer ?? 'nothing'}). In an agent's sandbox, run it outside; without a GPU, leave this check to a machine that has one.`);
}
console.log(`GPU: ${renderer}`);
if (loadavg()[0] > cpus().length / 2) console.log(`Note: the machine is busy (load ${loadavg()[0].toFixed(1)}), so small slowdowns may go unseen.`);

// ---- the two sites ------------------------------------------------------------------------------

// what is running, ended with this script: a tool takes its Chrome with it
const running = new Set();
process.on('exit', () => { for (const child of running) child.kill(); });
function run(command, a, options = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, a, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    running.add(child);
    child.on('exit', () => running.delete(child));
    let output = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { output += d; });
    child.on('error', fail);
    child.on('close', (code) => done({ code, output }));
  });
}
async function must(command, a, options) {
  const { code, output } = await run(command, a, options);
  if (code !== 0) throw new Error(`${command} ${a.join(' ')} failed:\n${output.slice(-4000)}`);
}

// A tree's site. Its tiles, minutes of work, are kept by what they are built from: a change to
// the viewer alone takes the base's.
async function build(side) {
  const tree = trees[side], src = join(work, side), site = join(work, `${side}-site`);
  const id = (path) => git('rev-parse', `${tree}:${path}`);
  // both on the ground there is here, as it isn't in git; its index has the digests
  const made = join(root, 'tiles/made');
  const key = createHash('sha256').update([process.version, ...['tiles', 'build', 'package-lock.json'].map(id), readFileSync(join(made, 'index.json'))].join()).digest('hex').slice(0, 16);
  const tiles = join(cache, `tiles-${key}`), missing = !existsSync(tiles);
  mkdirSync(src);
  await must('sh', ['-c', 'git archive "$1" -- build viewer source/trees/LICENSE-ez-tree package.json package-lock.json $3 | tar -x -C "$2"', 'sh', tree, src, missing ? 'tiles' : ''], { cwd: root });
  if (readFileSync(join(src, 'package-lock.json')).equals(readFileSync(join(root, 'package-lock.json')))) {
    symlinkSync(join(root, 'node_modules'), join(src, 'node_modules'));
  } else await must('npm', ['ci', '--omit=dev'], { cwd: src });
  if (missing) {
    say(`${side}: building the tiles (minutes, once for each state of tiles/ and build/)`);
    const part = join(work, `${side}-tiles`);
    symlinkSync(made, join(src, 'tiles/made'));
    await must('node', ['build/build.mjs', 'tiles', part], { cwd: src });
    // the two sides may have built the same
    if (!existsSync(tiles)) renameSync(part, tiles);
  }
  utimesSync(tiles, new Date(), new Date());
  await must('cp', ['-rl', tiles, site]);
  await must('sh', ['build/page.sh', site, 'local'], { cwd: src });
  return site;
}
const sites = {};
sites.base = await build('base');
sites.change = await build('change');
const kept = readdirSync(cache).filter((f) => f.startsWith('tiles-')).map((f) => join(cache, f));
for (const old of kept.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs).slice(4)) rmSync(old, { recursive: true, force: true });
say('both sites are built');
const SIDES = ['base', 'change'];
const urls = { base: await serve(sites.base), change: await serve(sites.change) };

const failures = [], warnings = [];
const tool = (name, ...a) => run('node', [join(root, 'tools', name), ...a]);

// what each side's page logs, the same text for both sides
const logged = { base: new Set(), change: new Set() };
const log = (side, text) => logged[side].add(text.replaceAll(urls[side], '').replace(/0x[0-9a-f]+/gi, '').split('\n')[0].slice(0, 300));

// ---- smoke --------------------------------------------------------------------------------------

if (only.includes('smoke')) {
  const { code, output } = await tool('smoke.mjs', sites.change, '--gpu');
  if (code !== 0) {
    failures.push('smoke.mjs fails on the GPU');
    console.log(output);
  }
  say(`smoke: ${code === 0 ? 'ok' : 'FAILED'}`);
}

// ---- pictures -----------------------------------------------------------------------------------

// In the page: how much of two pictures differs by more than a few levels, and a picture of where
// (the change's in grey, what differs in red).
const difference = async (a, b) => {
  const [before, after] = await Promise.all([a, b].map(async (data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [image.width, image.height];
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0);
    return { canvas, g, pixels: g.getImageData(0, 0, image.width, image.height) };
  }));
  const p = before.pixels.data, q = after.pixels.data;
  let n = 0;
  for (let i = 0; i < q.length; i += 4) {
    const off = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2])) > 8;
    if (off) n++;
    const grey = (q[i] + q[i + 1] + q[i + 2]) / 6;
    [q[i], q[i + 1], q[i + 2]] = off ? [255, 0, 0] : [grey, grey, grey];
  }
  after.g.putImageData(after.pixels, 0, 0);
  return { percent: 400 * n / q.length, png: after.canvas.toDataURL('image/png').split(',')[1] };
};

if (only.includes('shots')) {
  const out = resolve(outDir ?? mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'bern3d-gpu-check-')));
  const taken = await Promise.all(SIDES.map((side) => tool('shots.mjs', urls[side], join(out, side), '--gpu', '--timeout=120',
    `--json=${join(work, `${side}-shots.json`)}`, ...Object.entries(SHOTS).map(([name, hash]) => `${name}=${hash}`))));
  // (it exits 1 for errors and unfinished views, too, but writes the file only when it got through)
  const views = SIDES.map((side, i) => {
    const file = join(work, `${side}-shots.json`);
    if (!existsSync(file)) throw new Error(`shots.mjs failed:\n${taken[i].output}`);
    return JSON.parse(readFileSync(file, 'utf8'));
  });
  views.forEach((list, i) => { for (const v of list) for (const e of v.errors) log(SIDES[i], e); });
  views[1].forEach(({ name, ready, seconds }, i) => {
    if (ready) return;
    if (views[0][i].ready) failures.push(`${name}: still loading after ${seconds} s`);
    else warnings.push(`${name}: still loading after ${seconds} s, as in the base`);
  });
  say(`pictures in ${out}`);
  for (const name of Object.keys(SHOTS)) {
    const [a, b] = SIDES.map((side) => readFileSync(join(out, side, `${name}.png`)));
    if (a.equals(b)) { console.log(`  ${name.padEnd(12)} the same`); continue; }
    const { percent, png } = await evaluate(`(${difference})('${a.toString('base64')}', '${b.toString('base64')}')`);
    const file = join(out, `${name}-difference.png`);
    writeFileSync(file, Buffer.from(png, 'base64'));
    console.log(`  ${name.padEnd(12)} ${percent < 0.01 ? 'hardly' : `${percent.toFixed(2)}% of it`} differs: ${file}, base/${name}.png, change/${name}.png`);
  }
}

// ---- speed --------------------------------------------------------------------------------------

// In the page. The viewer's draw begins with controls.update(), where the clocks start (and the
// flight moves the camera); they stop in a callback asked for after the draw. The GPU's timer so
// runs round everything the viewer draws. `path` is a flight of path.ms, else `count` frames.
// At the browser's own pace: without its limit frames pile up, and the flight stalls for up to
// half a second at a time where nobody would see it.
const frames = async (count, path) => {
  const { renderer: r, camera, controls, city } = bern3d, gl = r.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) throw new Error('no GPU timer (EXT_disjoint_timer_query_webgl2)');
  const js = [], gaps = [], queries = [], update = controls.update;
  let loading = 0, begun = 0, last = 0, query = null;
  const start = performance.now(), frame = () => new Promise((f) => { bern3d.invalidate(); requestAnimationFrame(f); });
  controls.update = function (...a) {
    if (!begun) {
      begun = performance.now();
      if (path) {
        const t = Math.min((begun - start) / path.ms, 1) * (path.spots.length - 1), leg = Math.min(Math.floor(t), path.spots.length - 2);
        const pose = path.spots[leg].map((v, k) => v + (path.spots[leg + 1][k] - v) * (t - leg));
        camera.position.fromArray(pose, 0);
        controls.target.fromArray(pose, 3);
      }
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query = gl.createQuery());
    }
    return update.apply(this, a);
  };
  try {
    while (path ? performance.now() - start < path.ms : js.length < count) {
      begun = 0;
      const now = await frame();
      if (!begun) throw new Error('the viewer drew no frame through controls.update()');
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      queries.push(query);
      js.push(performance.now() - begun);
      if (last) gaps.push(now - last);
      last = now;
      if (city.loading) loading++;
    }
  } finally { controls.update = update; }
  const gpu = [];
  for (const q of queries) {
    for (let k = 0; k < 200 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); k++) await new Promise((f) => setTimeout(f, 10));
    gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
    gl.deleteQuery(q);
  }
  if (gl.getParameter(ext.GPU_DISJOINT_EXT)) throw new Error('the GPU timer was interrupted');
  const at = (list, p) => list.sort((a, b) => a - b)[Math.floor(p * (list.length - 1))];
  return { gpu: at(gpu, 0.5), js: at(js, 0.5), slowest: at(js, 0.99), late: gaps.filter((g) => g > 50).reduce((s, g) => s + g, 0), loading };
};
const programs = `bern3d.renderer.info.programs.map((p) => p.cacheKey)`;

// each measure's values by side, in ms; `least` is the smallest difference that counts at all
const measures = new Map();
function note(name, least, side, value) {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name}: no value (${side})`);
  if (!measures.has(name)) measures.set(name, { least, base: [], change: [] });
  measures.get(name)[side].push(value);
}
const later = { base: 0, change: 0 };
let current = 'base';
const complain = (text) => {
  if (/GL_INVALID|INVALID_(OPERATION|VALUE|ENUM)|WebGLProgram|CONTEXT_LOST/i.test(text)) log(current, text);
};
on('Log.entryAdded', ({ entry }) => complain(entry.text));
on('Runtime.consoleAPICalled', ({ args: a }) => complain(a.map((x) => x.value ?? x.description).join(' ')));

let visits = 0;
async function open(side, hash) {
  await send('Page.navigate', { url: `${urls[side]}?check=${++visits}#${hash}` });
  if (!await waitLoaded(chrome, 120000, 4, 250)) throw new Error(`${side} is still loading after two minutes (#${hash})`);
}
async function measure(side) {
  current = side;
  errors.length = 0;
  await open(side, LIVE);
  const atStart = new Set(await evaluate(programs));
  const spots = Object.entries(SPOTS);
  await flight(side, 'pan', PAN, 4000);
  for (const t of [0, 0.25, 0.5, 0.75, 1]) await stand(side, 'the pan', PAN[0].map((v, k) => v + (PAN[1][k] - v) * t));
  await flight(side, 'pan again', PAN, 4000, false);
  await flight(side, 'flight', spots.map(([, v]) => v), 12000);
  for (const [name, v] of spots) {
    await stand(side, name, v);
    still(side, name, await evaluate(`(${frames})(60)`));
  }
  later[side] = (await evaluate(programs)).filter((p) => !atStart.has(p)).length;
  await open(side, `cam=${SPOTS.street}&${RAIN}`);
  still(side, 'rain at night', await evaluate(`(${frames})(60)`));
  for (const e of errors) log(side, e);

  // in a Chrome of its own, with nothing kept from a run before, and this one still
  await send('Page.navigate', { url: 'about:blank' });
  const json = join(work, 'startup.json');
  const { code, output } = await tool('startup.mjs', `${urls[side]}#${LIVE}`, '--gpu', '--runs=1', '--timeout=120', `--json=${json}`);
  if (code !== 0) throw new Error(`startup.mjs failed:\n${output}`);
  const [{ marks, longTasksMs }] = JSON.parse(readFileSync(json));
  note('start: first tile', 100, side, marks.firstTile);
  note('start: view complete', 300, side, marks.loaded);
  note('start: page blocked', 150, side, longTasksMs);
}
// the camera at v, and its tiles in
async function stand(side, name, v) {
  await evaluate(`(() => {
    const v = ${JSON.stringify(v)};
    bern3d.camera.position.fromArray(v, 0);
    bern3d.controls.target.fromArray(v, 3);
    bern3d.controls.update();
    bern3d.invalidate();
  })()`);
  if (!await waitLoaded(chrome, 120000, 3, 200)) throw new Error(`${side}: ${name} is still loading after two minutes`);
}
function still(side, name, { gpu, js }) {
  if (!(gpu > 0.1 && js > 0)) throw new Error(`${side}: ${name} measured nothing (GPU ${gpu} ms, JavaScript ${js} ms)`);
  note(`${name}: GPU`, 1, side, gpu);
  note(`${name}: JavaScript`, 1, side, js);
}
async function flight(side, name, spots, ms, arriving = true) {
  const seen = await evaluate(`(${frames})(0, ${JSON.stringify({ spots, ms })})`);
  if (arriving && !seen.loading) throw new Error(`${side}: no tiles arrived during the ${name}, so it measured nothing`);
  if (!arriving && seen.loading) console.log(`  ${side}: still loading in ${seen.loading} frames of the ${name}`);
  still(side, name, seen);
  note(`${name}: JavaScript, slowest 1%`, 2, side, seen.slowest);
  note(`${name}: in frames over 50 ms`, 50, side, seen.late);
}

const median = (list) => {
  const a = [...list].sort((x, y) => x - y), m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
// beyond the spread: each side's median outside what the other side came to in any run
function verdict({ base, change, least }) {
  const a = median(base), b = median(change), ratio = b / a;
  if (b - a > least && ratio > WARN && b > Math.max(...base) && a < Math.min(...change)) return ratio > FAIL ? 'SLOWER' : 'slower';
  if (a - b > least && ratio < 1 / WARN && b < Math.min(...base) && a > Math.max(...change)) return 'faster';
  return '';
}

if (only.includes('speed')) {
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await open('base', LIVE);   // the files into memory, the GPU out of its sleep
  const rounds = async () => {
    for (let r = 0; r < ROUNDS; r++) {
      for (const side of r % 2 ? [...SIDES].reverse() : SIDES) await measure(side);
      say(`speed: round ${r + 1} of ${ROUNDS}`);
    }
  };
  await rounds();
  if ([...measures.values()].some((m) => /slower/i.test(verdict(m)))) {
    say('something looks slower, measuring as often again');
    await rounds();
  }
  console.log(`\n${''.padEnd(36)}${'base'.padStart(9)}${'change'.padStart(9)}   (medians in ms, and the least and most of the runs)`);
  for (const [name, m] of measures) {
    const { base, change } = m, v = verdict(m), n = (x) => x.toFixed(x < 100 ? 1 : 0);
    const range = (list) => `${n(Math.min(...list))}–${n(Math.max(...list))}`;
    console.log(`${name.padEnd(36)}${n(median(base)).padStart(9)}${n(median(change)).padStart(9)}   ${`${range(base)} | ${range(change)}`.padEnd(28)} ${v}`);
    const line = `${name}: ${n(median(base))} → ${n(median(change))} ms`;
    if (v === 'SLOWER') failures.push(line);
    if (v === 'slower') warnings.push(line);
  }
  if (later.change > later.base) warnings.push(`${later.change} shaders compiled only once the camera moves (${later.base} in the base): each can stutter`);
}

// ---- memory -------------------------------------------------------------------------------------

if (only.includes('memory')) {
  const held = {};
  for (const side of SIDES) {
    current = side;
    errors.length = 0;
    await open(side, `time=12:00&${STILL}`);
    held[side] = await laps(chrome, Object.values(SPOTS));
    for (const e of errors) log(side, e);
  }
  for (const what of Object.keys(held.change[0])) {
    const [a, b] = SIDES.map((side) => held[side].map((h) => h[what]));
    console.log(`  ${what.padEnd(12)} after each lap: ${a.join(', ')} | ${b.join(', ')}`);
    if (grows(b) && !grows(a)) warnings.push(`${what} held go on growing, lap by lap: ${b.join(', ')} (base ${a.join(', ')})`);
  }
  say('memory: three laps');
}

for (const text of logged.change) {
  if (logged.base.has(text)) console.log(`the base logs this too: ${text}`);
  else failures.push(`logged by the page: ${text}`);
}

console.log(`\n${failures.map((f) => `FAIL ${f}\n`).join('')}${warnings.map((w) => `warn ${w}\n`).join('')}`
  + `${failures.length ? `${failures.length} failed` : 'ok'}, in ${((Date.now() - began) / 60000).toFixed(1)} minutes`);
process.exit(failures.length ? 1 : 0);
