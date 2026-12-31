// What the built site asks of a device, in numbers that hardly differ between machines: draw calls,
// triangles and the bytes of the geometry drawn at a few views, the shaders and textures, and what
// the start downloads. A pull request is compared with the published site by them (.github/workflows/pages.yml).
//
//   nix develop -c node tools/budget.mjs public --out=budget.json        measure a built site
//   node tools/budget.mjs --compare BASE.json HEAD.json                  Markdown; exits 1 on a FAIL
//
// Nothing is rasterised: the page's WebGL draw calls are replaced by ones that do nothing, while
// three.js goes on counting them, so software rendering costs next to nothing. Whether the picture
// is right is for tools/smoke.mjs and tools/shots.mjs, and frame times are for a real GPU.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { launch, serve } from './chrome.mjs';
import { options } from './options.mjs';
import { waitLoaded } from './readiness.mjs';
import { installStorage } from './storage.mjs';

// New detail costs something, so an increase is reported from WARN and fails only from FAIL, far
// more than a detail should cost; both only from the least that counts (`min`, in the unit shown).
const WARN = 1.1, FAIL = 1.5;
const PER_VIEW = {
  calls: { name: 'Draw calls', min: 30, show: (n) => `${n}` },
  triangles: { name: 'Triangles', min: 200e3, show: (n) => `${(n / 1e6).toFixed(2)}M` },
  geometry: { name: 'Geometry', min: 5e6, show: (n) => `${(n / 1e6).toFixed(1)} MB` },
};
const AT_START = {
  shaders: { name: 'Shaders', min: 5, show: (n) => `${n}` },
  textures: { name: 'Textures', min: 20e6, show: (n) => `${(n / 1e6).toFixed(1)} MB` },
  requests: { name: 'Requests', min: 30, show: (n) => `${n}` },
  bytes: { name: 'Downloads', min: 2e6, show: (n) => `${(n / 1e6).toFixed(1)} MB` },
};
// A layer (the buildings, the trees, …) left with less than this share of its triangles over all the
// views is broken data or a broken module, which the page survives; the smallest ones aren't judged.
const LOST = 1 / 3, LAYER_MIN = 5000;
// The eye and the point looked at, as cam= in docs/links.md: along the street, among the
// tracks, out by the edge and over the whole city. The start view comes first, from a fresh page.
const VIEWS = {
  street: [1330, 60, 290, 1140, 10, 345],
  tracks: [1750, 110, -1750, 1375, 0, -1640],
  outskirts: [2500, 200, -3000, 1900, 0, -2400],
  above: [600, 4000, 3600, 600, 0, -600],
};
// a weekday at noon, whenever this runs: the same vehicles are out
const CLOCK = '2026-11-10T12:00:00+01:00';
const TIMEOUT = 180000;   // ms, for a view to load
// numbers counted by other versions of the scripts that count aren't compared
const COUNTED_BY = ['budget.mjs', 'storage.mjs', 'readiness.mjs'].reduce((h, f) => h.update(readFileSync(new URL(f, import.meta.url))),
  createHash('sha256')).digest('hex').slice(0, 16);

const { files, fail, out, compare: comparing } = options('budget.mjs SITE [--out=FILE]\n       budget.mjs --compare BASE.json HEAD.json');
if (files.length !== (comparing ? 2 : 1)) fail(comparing ? 'two files to compare' : 'one built site');
if (comparing) {
  const { failed, markdown } = compare(...files.map((f) => JSON.parse(readFileSync(f, 'utf8'))));
  console.log(markdown);
  process.exit(failed ? 1 : 0);
}
const result = await measure(files[0]);
if (out) writeFileSync(out, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(0);

// In the page before its own scripts: the clock, and the draws that do nothing.
function prepare(clock) {
  const shift = clock - Date.now(), RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [RealDate.now() + shift])); }
    static now() { return RealDate.now() + shift; }
  };
  const gl = WebGL2RenderingContext.prototype, nothing = () => {};
  for (const f of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) gl[f] = nothing;
  const { getExtension } = gl;
  gl.getExtension = function (name) {
    const extension = getExtension.call(this, name);
    if (name === 'WEBGL_multi_draw' && extension) {
      for (const f of ['multiDrawArraysWEBGL', 'multiDrawElementsWEBGL']) extension[f] = nothing;
    }
    return extension;
  };
}

// In the page: one frame's draws, by what is drawn (the mesh's name up to its kind, such as
// "trees"), and the bytes of the geometry in it.
async function countFrame() {
  const { renderer, invalidate } = bern3d, { render } = renderer.info;
  const direct = renderer.renderBufferDirect, layers = {}, arrays = new Set();
  let calls = 0, triangles = 0;
  renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
    const before = render.triangles, drawn = render.calls;
    direct.call(this, camera, scene, geometry, material, object, group);
    calls += render.calls - drawn;
    triangles += render.triangles - before;
    const [kind, layer] = object.name.split(': ');
    // the city's tiles by layer, the trees and the others by kind: their parts change more often
    const name = kind === 'city' ? layer : kind || 'other';
    layers[name] = (layers[name] ?? 0) + render.triangles - before;
    for (const a of [...Object.values(geometry.attributes), geometry.index]) {
      if (!a) continue;
      const buffer = a.data ?? a;
      arrays.add(buffer.array ?? buffer);   // freed once sent, the buffer says its size (freeOnceSent in viewer/city.js)
    }
  };
  // one frame: the water keeps others coming
  const { frame: last } = render;
  invalidate();
  while (render.frame === last) await new Promise(requestAnimationFrame);
  renderer.renderBufferDirect = direct;
  return { calls, triangles, geometry: [...arrays].reduce((s, a) => s + a.byteLength, 0), layers };
}

async function measure(site) {
  const url = await serve(site);
  const chrome = await launch(), { send, on, evaluate: page, errors } = chrome;
  let requests = 0, bytes = 0;
  on('Network.loadingFinished', ({ encodedDataLength }) => { requests++; bytes += encodedDataLength; });
  await send('Network.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${prepare})(${Date.parse(CLOCK)}); (${installStorage})()` });
  await send('Page.navigate', { url: `${url}#hold&weather=none` });
  const loaded = async (name) => {
    if (await waitLoaded(chrome, TIMEOUT, 10, 100)) return;
    throw new Error(`${name}: still loading after ${TIMEOUT / 1000} s${errors.length ? `, the first error: ${errors[0]}` : ''}`);
  };
  await loaded('start');
  const views = { start: await page(`(${countFrame})()`) };
  const start = { shaders: await page('bern3d.renderer.info.programs.length'), textures: await page('storageReport.textures'), requests, bytes };
  for (const [name, v] of Object.entries(VIEWS)) {
    await page(`(() => {
      const { camera, controls, invalidate } = bern3d;
      camera.position.fromArray(${JSON.stringify(v)}, 0);
      controls.target.fromArray(${JSON.stringify(v)}, 3);
      controls.update();
      invalidate();
    })()`);
    await loaded(name);
    views[name] = await page(`(${countFrame})()`);
  }
  const uncounted = await page('({ ...storageReport.unknownFormats, ...storageReport.unsupported })');
  if (Object.keys(uncounted).length) throw new Error(`textures that storage.mjs can't size, by format: ${JSON.stringify(uncounted)}`);
  if (errors.length) throw new Error(`errors in the page: ${[...new Set(errors)].join('\n').slice(0, 2000)}`);
  return { countedBy: COUNTED_BY, start, views };
}

function compare(base, head) {
  if (base.countedBy !== head.countedBy) {
    return { failed: false, markdown: '### Budget: not compared\n\n⚠️ How tools/budget.mjs counts has changed since the published site was counted.' };
  }
  const failures = [], warnings = [], rows = [];
  const cell = (where, { name, min, show }, a, b) => {
    const grown = b - a > min ? b / a : 1;
    const percent = Math.round((b / a - 1) * 100);
    const to = `${show(b)} (${percent > 0 ? '+' : ''}${percent}%)`;
    const text = `${where}: ${name.toLowerCase()} from ${show(a)} to ${to}`;
    if (grown >= FAIL) failures.push(text);
    else if (grown >= WARN) warnings.push(text);
    return percent ? `**${to}**` : to;
  };
  const table = (first, measures) => rows.push('', `| ${[first, ...Object.values(measures).map((m) => m.name)].join(' | ')} |`,
    `|---|${Object.keys(measures).map(() => '--:|').join('')}`);
  const row = (where, measures, a, b) => rows.push(`| ${where} | ${Object.entries(measures).map(([k, m]) => cell(where, m, a[k], b[k])).join(' | ')} |`);
  table('View', PER_VIEW);
  for (const view of Object.keys(head.views)) row(view, PER_VIEW, base.views[view], head.views[view]);
  table('', AT_START);
  row('the start', AT_START, base.start, head.start);
  const sum = (r, layer) => Object.values(r.views).reduce((s, v) => s + (v.layers[layer] ?? 0), 0);
  for (const layer of new Set(Object.values(base.views).flatMap((v) => Object.keys(v.layers)))) {
    const a = sum(base, layer), b = sum(head, layer);
    if (a < LAYER_MIN || b > a / WARN) continue;
    const text = `the ${layer}: ${Math.round((1 - b / a) * 100)}% fewer triangles over all the views`;
    if (b < a * LOST) failures.push(`${text}: are they still there?`);
    else warnings.push(text);
  }
  const title = failures.length ? 'more than new detail should cost, or something missing' : warnings.length ? 'fine, with changes to look at' : 'fine';
  return { failed: failures.length > 0, markdown: [`### Budget against the published site: ${title}`, '',
    ...failures.map((f) => `- ❌ ${f}`), ...warnings.map((w) => `- ⚠️ ${w}`), ...rows].join('\n') };
}
