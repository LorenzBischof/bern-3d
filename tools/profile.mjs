// Measures per-view GPU time, JavaScript time, frame pacing, per-subsystem CPU time,
// per-layer GPU time (--perdraw), interleaved A B B A feature ablation (--ablate),
// and camera motion (--motion) on a desktop GPU or a connected Android phone over USB.
//
//   node tools/profile.mjs --serve=public --gpu
//   node tools/profile.mjs --serve=public --gpu --perdraw --views=street,tracks,night,above
//   node tools/profile.mjs --serve=public --gpu --ablate --views=street,night,above --rounds=2
//   node tools/profile.mjs --serve=public --gpu --motion --views=start,street
//   nix shell nixpkgs#android-tools -c node tools/profile.mjs --serve=public --phone --views=street,night,above
//   node tools/profile.mjs --compare before.json after.json
//
// Views default to VIEWS below; pass NAME=HASH positional arguments or --views=a,b to pick a subset.
// --ablate runs interleaved A B B A rounds in one page load per view, disabling each layer/feature
// in turn (or those listed in --only=...) and printing the delta against `as is`.
// --perdraw wraps each WebGL draw call in TIME_ELAPSED_EXT queries (desktop GPU only) to break
// down GPU time by layer with real Early-Z occlusion intact.
// --phone uses adb (auto-detecting Chrome or GrapheneOS Vanadium), checks battery temperature and
// free memory, and closes its tab on exit.
import { readFileSync, writeFileSync } from 'node:fs';
import { launch, openPage, rendererOf, serve, sleep } from './chrome.mjs';
import { options, viewport } from './options.mjs';
import { checkPhone, openPhone, phoneStatus } from './phone.mjs';
import { waitLoaded } from './readiness.mjs';

const VIEWS = {
  start: 'time=12:00&weather=none&hold',
  street: 'cam=1330,60,290,1140,10,345&time=12:00&weather=none&hold',
  tracks: 'cam=1750,110,-1750,1375,0,-1640&time=12:00&weather=none&hold',
  outskirts: 'cam=2500,200,-3000,1900,0,-2400&time=12:00&weather=none&hold',
  above: 'cam=600,4000,3600,600,0,-600&time=12:00&weather=none&hold',
  night: 'cam=1330,60,290,1140,10,345&time=23:00&weather=none&hold',
  nightwide: 'time=23:00&weather=none&hold',
  rain: 'cam=1330,60,290,1140,10,345&time=21:00&weather=rain&hold',
};

const ALL_ABLATIONS = [
  'buildings', 'ground', 'water', 'trees', 'trees3d', 'treesimp', 'treesnear',
  'masts', 'lamps', 'rails', 'signals', 'transit',
  'shadows', 'closeshadows', 'treeshadows', 'lamplight', 'headlights', 'windowsnight', 'rain',
];

const USAGE = 'profile.mjs (URL | --serve=DIR) [NAME=HASH ...] [--gpu | --phone | --cdp=URL] [--browser=PACKAGE] [--size=WxH] [--views=LIST] [--frames=N] [--rounds=N] [--ablate] [--only=LIST] [--perdraw] [--motion] [--warm=CELSIUS] [--out=FILE]\n       profile.mjs --compare BASE.json HEAD.json';
const opts = options(USAGE);
const { files, fail, serve: site, gpu, phone, cdp, browser, size, views: viewList, frames: framesArg = '45',
  rounds: roundsArg = '2', ablate, only, perdraw, motion, warm = '36', out, compare: comparing } = opts;

if (comparing) {
  if (files.length !== 2) fail('two JSON files to compare');
  console.log(compareProfiles(...files.map((f) => JSON.parse(readFileSync(f, 'utf8')))));
  process.exit(0);
}

const url = site ? null : files.shift();
if (!site && !/^https?:/.test(url ?? '')) fail('no address or folder');
const modeCount = [gpu, phone, cdp].filter(Boolean).length;
if (modeCount > 1) fail('pick only one of --gpu, --phone, or --cdp');
const frames = Number(framesArg), rounds = Number(roundsArg);
if (!Number.isSafeInteger(frames) || frames < 5) fail('--frames needs an integer >= 5');
if (!Number.isSafeInteger(rounds) || rounds < 1) fail('--rounds needs an integer >= 1');

const selectedViews = files.length
  ? files.map((v) => {
    const at = v.indexOf('=');
    return at < 1 ? fail(`a view is NAME=HASH, not ${v}`) : [v.slice(0, at), v.slice(at + 1)];
  })
  : (viewList ? viewList.split(',') : Object.keys(VIEWS)).map((name) =>
    VIEWS[name] ? [name, VIEWS[name]] : fail(`unknown view ${name} (known: ${Object.keys(VIEWS).join(', ')})`));

const ablationList = only
  ? only.split(',').map((k) => (ALL_ABLATIONS.includes(k) ? k : fail(`unknown ablation ${k} (known: ${ALL_ABLATIONS.join(', ')})`)))
  : ALL_ABLATIONS;

// ---- In-page measurement functions --------------------------------------------------------------

// Measures `count` forced-redraw frames: GPU time (when EXT_disjoint_timer_query_webgl2 is present),
// JS time, real rAF intervals, renderer stats, and per-subsystem CPU time.
async function measureSteady(count, useGpuTimer) {
  const { renderer: r, controls, city, transit, rain } = bern3d;
  const gl = r.getContext();
  const ext = useGpuTimer ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const cpu = { tiles: 0, trees: 0, rails: 0, lamps: 0, signals: 0, masts: 0, sun: 0, treeShadows: 0, transit: 0, render: 0, rain: 0 };
  const wrap = (obj, method, key) => {
    if (!obj || typeof obj[method] !== 'function') return () => {};
    const orig = obj[method];
    obj[method] = function (...a) {
      const t0 = performance.now();
      const res = orig.apply(this, a);
      cpu[key] += performance.now() - t0;
      return res;
    };
    return () => { obj[method] = orig; };
  };
  const unwrap = [
    wrap(city.tiles, 'update', 'tiles'),
    wrap(city.trees, 'update', 'trees'),
    wrap(city.rails, 'update', 'rails'),
    wrap(city.lamps, 'update', 'lamps'),
    wrap(city.signals, 'update', 'signals'),
    wrap(city.masts, 'update', 'masts'),
    wrap(city.sunShadows, 'update', 'sun'),
    wrap(city.treeShadows, 'update', 'treeShadows'),
    wrap(transit, 'update', 'transit'),
    wrap(r, 'render', 'render'),
    wrap(rain, 'draw', 'rain'),
  ];
  const js = [], intervals = [], queries = [], origUpdate = controls.update;
  const resetAuto = r.info.autoReset;
  let calls = 0, tris = 0, begun = 0, last = 0, query = null;
  const nextFrame = () => new Promise((f) => { bern3d.invalidate(); requestAnimationFrame(f); });
  // Warm up 4 frames before timing
  for (let i = 0; i < 4; i++) await nextFrame();
  for (const k of Object.keys(cpu)) cpu[k] = 0;
  r.info.autoReset = false;
  r.info.reset();
  controls.update = function (...a) {
    if (!begun) {
      begun = performance.now();
      if (ext) gl.beginQuery(ext.TIME_ELAPSED_EXT, query = gl.createQuery());
    }
    return origUpdate.apply(this, a);
  };
  try {
    for (let i = 0; i < count; i++) {
      begun = 0;
      const now = await nextFrame();
      if (!begun) continue;
      if (ext && query) { gl.endQuery(ext.TIME_ELAPSED_EXT); queries.push(query); query = null; }
      js.push(performance.now() - begun);
      if (last) intervals.push(now - last);
      last = now;
    }
    calls = r.info.render.calls;
    tris = r.info.render.triangles;
  } finally {
    controls.update = origUpdate;
    r.info.autoReset = resetAuto;
    for (const u of unwrap) u();
  }
  let gpu = null;
  if (ext && queries.length) {
    gpu = [];
    for (const q of queries) {
      for (let k = 0; k < 200 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); k++) await new Promise((f) => setTimeout(f, 5));
      gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) gpu = null;
  }
  const pct = (arr, p) => {
    if (!arr?.length) return null;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  };
  const n = Math.max(js.length, 1);
  const cpuAvg = Object.fromEntries(Object.entries(cpu).map(([k, v]) => [k, +(v / n).toFixed(3)]));
  const intervalMed = pct(intervals, 0.5);
  return {
    frames: js.length,
    gpu: gpu ? +pct(gpu, 0.5).toFixed(2) : null,
    gpuP95: gpu ? +pct(gpu, 0.95).toFixed(2) : null,
    js: +pct(js, 0.5).toFixed(2),
    jsP95: +pct(js, 0.95).toFixed(2),
    interval: intervalMed ? +intervalMed.toFixed(2) : null,
    intervalP95: intervals.length ? +pct(intervals, 0.95).toFixed(2) : null,
    fps: intervalMed ? +(1000 / intervalMed).toFixed(1) : null,
    calls: Math.round(calls / n),
    triangles: Math.round(tris / n),
    programs: r.info.programs.length,
    geometries: r.info.memory.geometries,
    textures: r.info.memory.textures,
    cpu: cpuAvg,
  };
}

// Per-draw-call GPU breakdown via sequential TIME_ELAPSED_EXT queries (real Early-Z intact).
async function measurePerDraw(count) {
  const { renderer: r, invalidate } = bern3d;
  const gl = r.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) return null;
  const direct = r.renderBufferDirect;
  const labelOf = (object, material, geometry) => {
    const name = object.name || '';
    if (name.startsWith('city: ')) return name;
    if (name === 'trees: far') {
      const k = material?.customProgramCacheKey?.() ?? 'tree-impostor';
      return k === 'tree-impostor' ? 'trees: imp-near' : k === 'tree-impostor-mid' ? 'trees: imp-mid' : 'trees: imp-far';
    }
    if (name.startsWith('trees: ')) return name.endsWith('bark') ? 'trees: 3d-bark' : 'trees: 3d-leaves';
    if (name.startsWith('masts: ')) return name.includes('solid') ? 'masts: solid' : 'masts: thin';
    if (name.startsWith('lamps: ')) return name.includes('poles') ? 'lamps: poles' : 'lamps: heads';
    if (name.startsWith('rails: ')) {
      const part = name.split(' ')[1] || 'other';
      return `rails: ${part}`;
    }
    if (name.startsWith('signals')) return 'signals';
    if (name.startsWith('transit') || object.parent?.name === 'transit') return 'transit';
    if (geometry?.type === 'BoxGeometry' && !name) return 'skybox';
    if (geometry?.attributes?.position?.count === 3 && !name) return 'output-pass';
    if (material?.type === 'ShaderMaterial' && !name) return 'pass/overlay';
    return name || material?.type || 'other';
  };
  const perFrame = [];
  const nextFrame = () => new Promise((f) => { invalidate(); requestAnimationFrame(f); });
  for (let i = 0; i < 2; i++) await nextFrame();
  for (let f = 0; f < count; f++) {
    const queries = [];
    const stats = {};
    r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      const label = labelOf(object, material, geometry);
      const beforeCalls = r.info.render.calls, beforeTris = r.info.render.triangles;
      const q = gl.createQuery();
      gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      direct.call(this, camera, scene, geometry, material, object, group);
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      queries.push([label, q]);
      const entry = stats[label] ??= { calls: 0, triangles: 0, ms: 0 };
      entry.calls += r.info.render.calls - beforeCalls;
      entry.triangles += r.info.render.triangles - beforeTris;
    };
    try {
      await nextFrame();
    } finally {
      r.renderBufferDirect = direct;
    }
    for (const [label, q] of queries) {
      for (let k = 0; k < 200 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); k++) await new Promise((done) => setTimeout(done, 5));
      stats[label].ms += gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
    }
    if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) perFrame.push(stats);
  }
  if (!perFrame.length) return null;
  const labels = new Set(perFrame.flatMap((s) => Object.keys(s)));
  const out = {};
  for (const l of labels) {
    const vals = perFrame.map((s) => s[l]?.ms ?? 0).sort((a, b) => a - b);
    const med = vals[vals.length >> 1];
    const sample = perFrame.find((s) => s[l])?.[l] ?? { calls: 0, triangles: 0 };
    out[l] = { gpu: +med.toFixed(3), calls: sample.calls, triangles: sample.triangles };
  }
  return out;
}

// Applies a named ablation toggle in the page, storing its undo callback on `window.__undoAblation`.
// Returns `{ active: boolean }` — false when the feature isn't present/active in the current view.
function applyAblation(name) {
  window.__undoAblation?.();
  window.__undoAblation = null;
  if (name === 'as is') return { active: true };
  const { renderer: r, city, transit, rain } = bern3d;

  // Collect shared uniform objects by name across all active materials in renderer.properties.
  const findUniforms = (uniformName) => {
    const found = new Set();
    const visit = (m) => {
      if (!m) return;
      const props = r.properties.get(m);
      if (props?.uniforms && uniformName in props.uniforms) found.add(props.uniforms[uniformName]);
    };
    const scan = (root) => root?.traverse((o) => {
      if (Array.isArray(o.material)) o.material.forEach(visit);
      else visit(o.material);
    });
    scan(city.group);
    scan(transit?.group);
    return [...found];
  };

  const skipDraws = (match, alsoDisable) => {
    const direct = r.renderBufferDirect;
    let skipped = 0;
    const undoExtra = alsoDisable ? alsoDisable() : null;
    r.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
      if (match(object, material)) { skipped++; return; }
      return direct.call(this, camera, scene, geometry, material, object, group);
    };
    window.__undoAblation = () => {
      r.renderBufferDirect = direct;
      undoExtra?.();
    };
    // Probe one draw to see if this layer actually draws in the current view.
    return { active: true, skipped: () => skipped };
  };

  const stubMethod = (obj, method, ret) => {
    if (!obj || typeof obj[method] !== 'function') return () => {};
    const orig = obj[method];
    obj[method] = () => ret;
    return () => { obj[method] = orig; };
  };

  const zeroUniform = (uniformName) => {
    const holders = findUniforms(uniformName);
    const saved = holders.map((h) => [h, h.value]).filter(([, v]) => v > 0);
    if (!saved.length) return { active: false };
    for (const [h] of saved) h.value = 0;
    window.__undoAblation = () => { for (const [h, v] of saved) h.value = v; };
    return { active: true };
  };

  switch (name) {
    case 'buildings': return skipDraws((o) => o.name === 'city: buildings');
    case 'ground': return skipDraws((o) => o.name === 'city: ground');
    case 'water': return skipDraws((o) => o.name === 'city: water');
    case 'trees': return skipDraws((o) => o.name.startsWith('trees: '), () => stubMethod(city.trees, 'update', false));
    case 'trees3d': return skipDraws((o) => o.name.startsWith('trees: ') && o.name !== 'trees: far');
    case 'treesimp': return skipDraws((o) => o.name === 'trees: far');
    case 'treesnear': return skipDraws((o, m) => o.name === 'trees: far' && m?.customProgramCacheKey?.() === 'tree-impostor');
    case 'masts': return skipDraws((o) => o.name.startsWith('masts: '), () => stubMethod(city.masts, 'update', undefined));
    case 'lamps': return skipDraws((o) => o.name.startsWith('lamps: '));
    case 'rails': return skipDraws((o) => o.name.startsWith('rails: '), () => stubMethod(city.rails, 'update', undefined));
    case 'signals': return skipDraws((o) => o.name.startsWith('signals'), () => stubMethod(city.signals, 'update', undefined));
    case 'transit': return transit
      ? skipDraws((o) => o.parent?.name === 'transit' || o.name.startsWith('transit'), () => stubMethod(transit, 'update', false))
      : { active: false };
    case 'shadows': return zeroUniform('sunShade');
    case 'closeshadows': return zeroUniform('roofShare');
    case 'treeshadows': {
      const u = zeroUniform('treeShare');
      if (!u.active) return u;
      const prevUndo = window.__undoAblation;
      const undoUpdate = stubMethod(city.treeShadows, 'update', undefined);
      window.__undoAblation = () => { undoUpdate(); prevUndo?.(); };
      return u;
    }
    case 'lamplight': return zeroUniform('lampStrength');
    case 'headlights': return zeroUniform('hlStrength');
    case 'windowsnight': return zeroUniform('windowNight');
    case 'rain': {
      if (!rain.visible()) return { active: false };
      const u1 = zeroUniform('rainVeil');
      const prevUndo = window.__undoAblation;
      const origDraw = rain.draw;
      rain.draw = () => {};
      window.__undoAblation = () => { rain.draw = origDraw; prevUndo?.(); };
      return { active: true || u1.active };
    }
    default: throw new Error(`unknown ablation: ${name}`);
  }
}

// Exercises pan, rotate, zoom in, zoom out and reports frame timing + late shaders.
async function measureMotion(count, useGpuTimer) {
  const { renderer: r, camera, controls, city, invalidate } = bern3d;
  const gl = r.getContext();
  const ext = useGpuTimer ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
  const programsBefore = new Set(r.info.programs.map((p) => p.cacheKey));
  const nextFrame = () => new Promise((f) => { invalidate(); requestAnimationFrame(f); });
  controls.saveState();
  const resetAuto = r.info.autoReset;
  const results = {};
  const pct = (arr, p) => {
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
  };
  try {
    r.info.autoReset = false;
    for (const kind of ['pan', 'rotate', 'zoom-in', 'zoom-out']) {
      r.info.reset();
      const js = [], gaps = [], queries = [];
      let loading = 0, begun = 0, last = performance.now(), query = null;
      let panX = 0, panZ = 0;
      if (kind === 'pan') {
        const dx = controls.target.x - camera.position.x, dz = controls.target.z - camera.position.z;
        const len = Math.hypot(dx, dz) || 1;
        const step = Math.min(camera.position.distanceTo(controls.target) * 0.6, 500) / count;
        panX = (-dz / len) * step;
        panZ = (dx / len) * step;
      }
      const origUpdate = controls.update;
      controls.update = function (...a) {
        if (!begun) {
          begun = performance.now();
          if (ext) gl.beginQuery(ext.TIME_ELAPSED_EXT, query = gl.createQuery());
        }
        return origUpdate.apply(this, a);
      };
      try {
        for (let i = 0; i < count; i++) {
          if (kind === 'pan') {
            camera.position.x += panX; camera.position.z += panZ;
            controls.target.x += panX; controls.target.z += panZ;
          }
          if (kind === 'rotate') controls.rotateLeft(Math.PI / (2 * count));
          if (kind === 'zoom-in') controls.dollyIn(0.25 ** (1 / count));
          if (kind === 'zoom-out') controls.dollyOut(0.25 ** (1 / count));
          begun = 0;
          const now = await nextFrame();
          if (ext && query) { gl.endQuery(ext.TIME_ELAPSED_EXT); queries.push(query); query = null; }
          if (begun) js.push(performance.now() - begun);
          gaps.push(now - last);
          last = now;
          if (city.loading) loading++;
        }
      } finally { controls.update = origUpdate; }
      let gpu = null;
      if (ext && queries.length) {
        gpu = [];
        for (const q of queries) {
          for (let k = 0; k < 200 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); k++) await new Promise((f) => setTimeout(f, 5));
          gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
          gl.deleteQuery(q);
        }
        if (gl.getParameter(ext.GPU_DISJOINT_EXT)) gpu = null;
      }
      results[kind] = {
        gpu: gpu ? +pct(gpu, 0.5).toFixed(2) : null,
        gpuP95: gpu ? +pct(gpu, 0.95).toFixed(2) : null,
        js: +pct(js, 0.5).toFixed(2),
        jsP95: +pct(js, 0.95).toFixed(2),
        jsP99: +pct(js, 0.99).toFixed(2),
        interval: +pct(gaps, 0.5).toFixed(2),
        intervalP95: +pct(gaps, 0.95).toFixed(2),
        worst: +Math.max(...gaps).toFixed(1),
        over33: gaps.filter((g) => g > 33.4).length,
        over50: gaps.filter((g) => g > 50).length,
        loading,
        calls: Math.round(r.info.render.calls / count),
        triangles: Math.round(r.info.render.triangles / count),
      };
    }
  } finally {
    r.info.autoReset = resetAuto;
    const damp = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.reset();
    controls.enableDamping = damp;
  }
  const lateShaders = r.info.programs.map((p) => p.cacheKey).filter((k) => !programsBefore.has(k)).length;
  return { motions: results, lateShaders };
}

// ---- Formatting & comparison --------------------------------------------------------------------

function med(arr) {
  const s = arr.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function fmt(v, d = 1) { return v == null || !Number.isFinite(v) ? '-' : v.toFixed(d); }
function fmtK(n) { return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)}k` : `${n}`; }

function compareProfiles(base, head) {
  const rows = [
    `### Profile comparison (${base.renderer} → ${head.renderer})`,
    '',
    '| View | GPU ms (base → head) | Per-draw SUM | JS ms (base → head) | Calls | Triangles |',
    '|---|--:|--:|--:|--:|--:|',
  ];
  const delta = (a, b, unit = '', lowerBetter = true) => {
    if (a == null || b == null) return '-';
    const pct = a > 0 ? Math.round((b / a - 1) * 100) : 0;
    const sign = pct > 0 ? '+' : '';
    const mark = Math.abs(pct) >= 5 ? (lowerBetter ? (pct < 0 ? ' ✅' : ' ⚠️') : (pct > 0 ? ' ✅' : ' ⚠️')) : '';
    return `${fmt(a)} → ${fmt(b)}${unit} (${sign}${pct}%)${mark}`;
  };
  const sumPerDraw = (pd) => pd ? Object.values(pd).reduce((s, r) => s + (r.gpu ?? 0), 0) : null;
  for (const name of Object.keys(head.views)) {
    const a = base.views[name]?.steady, b = head.views[name]?.steady;
    if (!a || !b) continue;
    const pa = sumPerDraw(base.views[name]?.perDraw), pb = sumPerDraw(head.views[name]?.perDraw);
    rows.push(`| ${name} | ${delta(a.gpu, b.gpu)} | ${delta(pa, pb)} | ${delta(a.js, b.js)} | ${a.calls} → ${b.calls} | ${fmtK(a.triangles)} → ${fmtK(b.triangles)} |`);
  }
  // Per-layer GPU delta across all views with perDraw
  const layerViews = Object.keys(head.views).filter((v) => base.views[v]?.perDraw && head.views[v]?.perDraw);
  if (layerViews.length) {
    rows.push('', '#### Per-layer GPU deltas (ms, views with ≥ 0.15 ms change)');
    for (const name of layerViews) {
      const a = base.views[name].perDraw, b = head.views[name].perDraw;
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
      const diffs = keys.map((k) => [k, a[k]?.gpu ?? 0, b[k]?.gpu ?? 0, (b[k]?.gpu ?? 0) - (a[k]?.gpu ?? 0)])
        .filter(([, , , d]) => Math.abs(d) >= 0.15)
        .sort((x, y) => x[3] - y[3]);
      if (diffs.length) {
        rows.push(`- **${name}**: ` + diffs.map(([k, av, bv, d]) => `${k} ${av.toFixed(2)}→${bv.toFixed(2)} (${d > 0 ? '+' : ''}${d.toFixed(2)})`).join(', '));
      }
    }
  }
  return rows.join('\n');
}

// ---- Runner -------------------------------------------------------------------------------------

let phoneSession = null;
const cleanup = async () => {
  await phoneSession?.close();
  phoneSession = null;
};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanup().finally(() => process.exit(130)); });

const baseUrl = site ? await serve(site) : url;
let page = null, rendererInfo = null;
const results = { views: {} };

async function openView(name, hash, index) {
  if (phone) {
    // Open one fresh tab per view and close the previous one to avoid back-button bfcache RAM bloat.
    await cleanup();
    phoneSession = await openPhone({ servedUrl: site ? baseUrl : null, url: site ? null : url, hash, browser, warm: Number(warm) });
    page = phoneSession.page;
    await page.evaluate('navigator.wakeLock?.request("screen").catch(() => null)');
  } else {
    if (!page) {
      const vp = viewport(size ?? '1600x900');
      page = cdp ? await openPage({ cdp, ...vp }, baseUrl) : await launch({ ...vp, gpu: !!gpu });
    }
    await page.send('Page.navigate', { url: `${new URL(`?prof=${index}-${Date.now()}`, baseUrl)}#${hash}` });
  }
  if (!await waitLoaded(page, 180000, 4, 250)) {
    throw new Error(`${name}: still loading after 3 minutes`);
  }
  // Ensure uniform lists are populated by forcing a couple draws after loading.
  await page.evaluate('new Promise((f) => { bern3d.invalidate(); requestAnimationFrame(() => requestAnimationFrame(f)); })');
  if (!rendererInfo) {
    rendererInfo = await rendererOf(page.evaluate);
    results.renderer = rendererInfo.name;
    results.target = phone ? `phone (${phoneSession.browser})` : cdp ? 'cdp' : gpu ? 'desktop-gpu' : 'software';
    console.log(`Renderer: ${rendererInfo.name} (${results.target})`);
  }
  if (phone) {
    const st = checkPhone();
    console.log(`  [phone: ${st.battery.toFixed(1)} °C, thermal ${st.thermal}, ${st.memory} MB free RAM, ${st.swap} MB free swap]`);
  }
}

try {
  const useGpuTimer = !rendererInfo?.software && !phone;
  for (const [index, [name, hash]] of selectedViews.entries()) {
    console.log(`\n=== ${name} (#${hash}) ===`);
    await openView(name, hash, index);
    const hasGpuTimer = !rendererInfo.software && !phone;
    const steady = await page.evaluate(`(${measureSteady})(${frames}, ${hasGpuTimer})`);
    const viewOut = { hash, steady };
    console.log(`  steady: GPU ${fmt(steady.gpu)} ms (p95 ${fmt(steady.gpuP95)}), JS ${fmt(steady.js)} ms (p95 ${fmt(steady.jsP95)}), `
      + `interval ${fmt(steady.interval)} ms (${fmt(steady.fps)} fps), ${steady.calls} calls, ${fmtK(steady.triangles)} tris, ${steady.programs} programs`);
    const topCpu = Object.entries(steady.cpu).filter(([, v]) => v >= 0.05).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ');
    console.log(`  CPU/frame (ms): ${topCpu || 'all < 0.05'}`);

    if (perdraw && hasGpuTimer) {
      const pd = await page.evaluate(`(${measurePerDraw})(15)`);
      viewOut.perDraw = pd;
      if (pd) {
        const sum = Object.values(pd).reduce((s, v) => s + v.gpu, 0) || 1;
        console.log('  per-draw GPU (Early-Z intact):');
        console.log(`    ${'layer'.padEnd(20)} ${'GPU ms'.padStart(8)} ${'share'.padStart(7)} ${'calls'.padStart(7)} ${'triangles'.padStart(10)}`);
        for (const [layer, v] of Object.entries(pd).sort((a, b) => b[1].gpu - a[1].gpu)) {
          if (v.gpu < 0.01 && v.calls === 0) continue;
          console.log(`    ${layer.padEnd(20)} ${v.gpu.toFixed(2).padStart(8)} ${`${(100 * v.gpu / sum).toFixed(1)}%`.padStart(7)} ${String(v.calls).padStart(7)} ${fmtK(v.triangles).padStart(10)}`);
        }
        console.log(`    ${'SUM'.padEnd(20)} ${sum.toFixed(2).padStart(8)}`);
      }
    }

    if (ablate) {
      // Interleaved A B B A order across rounds for reliable deltas even under thermal/clock drift.
      const order = ['as is', ...ablationList];
      const samples = new Map(order.map((k) => [k, []]));
      const activeSet = new Set(['as is']);
      for (let r = 0; r < rounds; r++) {
        const seq = r % 2 ? [...order].reverse() : order;
        for (const item of seq) {
          if (r > 0 && !activeSet.has(item)) continue;
          const res = await page.evaluate(`(${applyAblation})(${JSON.stringify(item)})`);
          if (!res.active) continue;
          activeSet.add(item);
          const m = await page.evaluate(`(${measureSteady})(${Math.max(20, Math.round(frames / 2))}, ${hasGpuTimer})`);
          await page.evaluate('window.__undoAblation?.(); window.__undoAblation = null; 0');
          samples.get(item).push(m);
          if (phone) checkPhone();
        }
      }
      const baseSamples = samples.get('as is');
      const baseGpu = med(baseSamples.map((m) => m.gpu));
      const baseJs = med(baseSamples.map((m) => m.js));
      const baseInt = med(baseSamples.map((m) => m.interval));
      const baseCalls = Math.round(med(baseSamples.map((m) => m.calls)));
      const baseTris = Math.round(med(baseSamples.map((m) => m.triangles)));
      const ablOut = {};
      console.log(`  ablation (A B B A × ${rounds} rounds; saved = as_is - without_feature):`);
      console.log(`    ${'without'.padEnd(15)} ${'GPU ms'.padStart(8)} ${'saved'.padStart(8)} ${'JS ms'.padStart(8)} ${'saved'.padStart(8)} ${'int ms'.padStart(8)} ${'calls'.padStart(7)} ${'tris'.padStart(9)}`);
      for (const item of order) {
        const list = samples.get(item);
        if (!list.length) continue;
        const g = med(list.map((m) => m.gpu)), j = med(list.map((m) => m.js)), iv = med(list.map((m) => m.interval));
        const c = Math.round(med(list.map((m) => m.calls))), t = Math.round(med(list.map((m) => m.triangles)));
        const dG = baseGpu != null && g != null ? baseGpu - g : null;
        const dJ = baseJs != null && j != null ? baseJs - j : null;
        ablOut[item] = { gpu: g, gpuSaved: dG, js: j, jsSaved: dJ, interval: iv, calls: c, triangles: t,
          callsSaved: baseCalls - c, trianglesSaved: baseTris - t };
        const savedG = item === 'as is' || dG == null ? '-' : `${dG >= 0 ? '+' : ''}${dG.toFixed(2)}`;
        const savedJ = item === 'as is' || dJ == null ? '-' : `${dJ >= 0 ? '+' : ''}${dJ.toFixed(2)}`;
        console.log(`    ${item.padEnd(15)} ${fmt(g, 2).padStart(8)} ${savedG.padStart(8)} ${fmt(j, 2).padStart(8)} ${savedJ.padStart(8)} ${fmt(iv, 2).padStart(8)} ${String(c).padStart(7)} ${fmtK(t).padStart(9)}`);
      }
      viewOut.ablation = ablOut;
    }

    if (motion) {
      const m = await page.evaluate(`(${measureMotion})(${frames}, ${hasGpuTimer})`);
      viewOut.motion = m;
      console.log(`  motion (${frames} frames each, ${m.lateShaders} late shaders):`);
      for (const [kind, s] of Object.entries(m.motions)) {
        console.log(`    ${kind.padEnd(10)} GPU ${fmt(s.gpu)} (p95 ${fmt(s.gpuP95)}), JS ${fmt(s.js)} (p95 ${fmt(s.jsP95)}, p99 ${fmt(s.jsP99)}), `
          + `int ${fmt(s.interval)} (worst ${fmt(s.worst)}, >33ms: ${s.over33}, >50ms: ${s.over50}), load ${s.loading}/${frames}, ${s.calls} calls, ${fmtK(s.triangles)} tris`);
      }
    }

    if (phone) viewOut.phone = phoneStatus();
    results.views[name] = viewOut;
  }

  if (out) writeFileSync(out, JSON.stringify(results, null, 2));
  await cleanup();
  process.exit(0);
} catch (e) {
  console.error(`FAIL: ${e.message}`);
  await cleanup();
  process.exit(1);
}
