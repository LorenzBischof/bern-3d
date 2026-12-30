// Headless Chrome for the tools here: a built site served on a free port, and Chrome with its
// page's DevTools connection. Needs Node 22 or later, for WebSocket; $CHROME names
// the browser (default: chromium).
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, extname, join, resolve, sep } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ms: how long Chrome may take to answer, unless a call says otherwise; longer than anything here takes
const ANSWER = 600000;

// The networks of --throttle, as DevTools' presets.
const THROTTLES = {
  '4g': { offline: false, latency: 40, downloadThroughput: 12e6 / 8, uploadThroughput: 4e6 / 8 },
  '3g': { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 0.75e6 / 8 },
};
export async function throttle(send, name) {
  if (!THROTTLES[name]) throw new Error(`--throttle is ${Object.keys(THROTTLES).join(' or ')}, not ${name}`);
  await send('Network.emulateNetworkConditions', THROTTLES[name]);
}

// What a page's Chrome draws with, and whether that is software. `name` is null without WebGL.
export async function rendererOf(evaluate) {
  const name = await evaluate(`(() => {
    const gl = document.createElement('canvas').getContext('webgl2'), e = gl?.getExtension('WEBGL_debug_renderer_info');
    return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : null;
  })()`);
  return { name, software: !name || /swiftshader|llvmpipe|software/i.test(name) };
}

// a static server for a built site, returning its address (docs/development.md, "Building"), with the types the viewer's files need
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary' };
export async function serve(dir) {
  const root = resolve(dir);
  if (!existsSync(join(root, 'tileset.json'))) throw new Error(`${root} holds no tileset.json: build the site first (docs/development.md, "Building")`);
  const server = http.createServer((req, res) => {
    let path;
    // not new URL(): the tiles renderer asks for //HASH.glb, which it would read as a host
    try { path = join(root, decodeURIComponent(req.url.split('?')[0])); } catch { res.writeHead(400).end(); return; }
    if (path !== root && !path.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (existsSync(path) && statSync(path).isDirectory()) path = join(path, 'index.html');
    if (!existsSync(path)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    createReadStream(path).on('error', () => res.destroy()).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}/`;
}

// The page a tool works on: a new Chrome's, or with --cdp=ADDRESS the tab of a running browser that
// has url's site open and in the foreground, as one in the background draws nothing.
export async function openPage({ cdp, gpu, width, height }, url) {
  if (!cdp) return launch({ width, height, gpu });
  const { origin } = new URL(url), page = await connect(cdp, `${origin}/`);
  if (await page.evaluate('document.hidden ? null : location.origin') !== origin) {
    throw new Error(`Open ${origin} in the foreground of the browser at ${cdp} first`);
  }
  return page;
}

const GPU = ['--enable-gpu', '--ignore-gpu-blocklist'];

// Drawing in software: with Mesa's lavapipe where $BERN3D_LAVAPIPE names its Vulkan driver file (the
// flake's shell does), else with Chrome's own SwiftShader, which is slower.
function software() {
  const driver = process.env.BERN3D_LAVAPIPE;
  if (!driver) return { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], env: {} };
  if (!existsSync(driver)) throw new Error(`$BERN3D_LAVAPIPE names ${driver}, which isn't there`);
  return { args: [...GPU, '--use-angle=vulkan', '--enable-features=Vulkan'], env: { VK_DRIVER_FILES: driver } };
}

// Ends a detached Chrome, with its whole group, and deletes its profile once this script ends. A shell
// waits for its pipe from here to close, which the system does even on SIGKILL. Chrome's own
// --remote-debugging-pipe isn't enough: a long draw in software holds up its quitting. Its helpers
// write to the profile for a moment longer, hence the retries.
export function endWithScript(chrome, profile) {
  const shell = spawn('sh', ['-c', 'read _; [ "$1" ] && kill -9 "-$1"; for _ in 1 2 3 4 5 6 7 8 9 10; do rm -rf "$2" && break; sleep 1; done',
    'sh', chrome.pid ?? '', profile], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
  shell.unref();
  shell.stdin.unref();
}

// Chrome, killed with its whole group however the script ends, drawing in software unless gpu.
// Returns its page's connection (connect).
function chromeBinary() {
  if (process.env.CHROME) return process.env.CHROME;
  const dirs = (process.env.PATH ?? '').split(delimiter);
  return ['chromium', 'google-chrome'].find((bin) => dirs.some((dir) => existsSync(join(dir, bin)))) ?? 'chromium';
}
export async function launch({ width = 1280, height = 720, gpu = false } = {}) {
  // in /tmp: under a long $TMPDIR the paths of Chrome's profile and temp sockets exceed the Unix limit
  const tmp = existsSync('/tmp') ? '/tmp' : tmpdir();
  const profile = mkdtempSync(join(tmp, 'bern3d-chrome-'));
  const { args, env } = gpu ? { args: GPU, env: {} } : software();
  const chrome = spawn(chromeBinary(), [
    '--headless=new', '--no-sandbox', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0',
    `--window-size=${width},${height}`, '--hide-scrollbars',
    '--disable-dev-shm-usage',   // a container's /dev/shm is small
    ...args,
    'about:blank',
  ], { stdio: 'ignore', detached: true, env: { ...process.env, TMPDIR: tmp, ...env } });
  let exited = null;
  chrome.on('error', (e) => { exited = e.message; });
  chrome.on('exit', (code, signal) => { exited ??= signal ?? code; });
  endWithScript(chrome, profile);
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(130));

  let port = null;
  for (let i = 0; i < 300 && !port && exited === null; i++) {
    try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0] || null; } catch {}
    if (!port) await sleep(50);
  }
  if (!port) throw new Error(`Chrome didn't start (${exited ?? 'no debugging port'}); $CHROME names it, default chromium`);

  const page = await connect(`http://127.0.0.1:${port}`);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  return page;
}

// The DevTools connection of a browser's page (`base` its debugging address, such as a
// phone's forwarded with `adb forward tcp:9222 localabstract:chrome_devtools_remote`).
// `prefer`, if given, picks the page whose address starts with it, else the first.
// Returns send(method, params), on(event, fn), evaluate(js), which throws what the page throws, and
// errors, what the page threw or logged as an error. A call fails when Chrome hasn't answered in
// ANSWER ms, or the ms given last, and every call does once Chrome or the page has crashed: then
// the error is marked `lost`, as trying again can't help.
export async function connect(base, prefer) {
  const pages = (await (await fetch(`${base}/json/list`)).json()).filter((t) => t.type === 'page');
  const target = pages.find((t) => prefer && t.url.startsWith(prefer)) ?? pages[0];
  if (!target) throw new Error(`${base} has no page open`);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, e) => { ws.onopen = r; ws.onerror = e; });
  let id = 0;
  const waiting = new Map(), listeners = new Map(), errors = [];
  let lost = null;
  const lose = (why) => {
    lost ??= Object.assign(new Error(why), { lost: true });
    for (const answer of waiting.values()) answer({ failure: lost });
  };
  ws.onclose = () => lose('Chrome is gone: did it crash?');
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { waiting.get(m.id)?.(m); return; }
    if (m.method === 'Inspector.targetCrashed') lose('the page crashed');
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !m.params.entry.url?.endsWith('/favicon.ico')) {
      errors.push(`${m.params.entry.text} ${m.params.entry.url ?? ''}`);
    }
    for (const fn of listeners.get(m.method) ?? []) fn(m.params);
  };
  const send = (method, params = {}, ms = ANSWER) => new Promise((r, e) => {
    if (lost) { e(lost); return; }
    const call = ++id;
    const answer = ({ result, error, failure }) => {
      clearTimeout(limit);
      waiting.delete(call);
      if (error || failure) e(failure ?? new Error(`${method}: ${error.message}`));
      else r(result);
    };
    const limit = setTimeout(answer, ms, { failure: new Error(`${method}: no answer in ${ms / 1000} s`) });
    waiting.set(call, answer);
    ws.send(JSON.stringify({ id: call, method, params }));
  });
  const on = (method, fn) => listeners.set(method, [...(listeners.get(method) ?? []), fn]);
  const evaluate = async (expression, ms) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, ms);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  for (const domain of ['Runtime', 'Page', 'Log', 'Inspector']) await send(`${domain}.enable`);
  return { send, on, evaluate, errors };
}

// For a call that may fail while a page loads: `value` then, but a crash stays an error.
export const unlessLost = (value) => (e) => {
  if (e.lost) throw e;
  return value;
};
