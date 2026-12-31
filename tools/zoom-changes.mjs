// What visibly changes in the city when zooming out: at each step the same view is drawn as the viewer draws it,
// with the squares in full detail, and with the trees in full detail too. As the camera is the same in the three,
// whatever differs is what leaving detail out does there, and comes or goes as one zooms past.
//
//   nix develop -c node tools/zoom-changes.mjs --serve=public OUT_DIR [NAME=HASH ...]
//   nix develop -c node tools/zoom-changes.mjs http://localhost:8000/ OUT_DIR ...
//   ... --by=1,1.25,1.6,2,2.5      how many times as far from the point looked at as the view (these are the default)
//   ... --scale=2                  the screen's pixels in one of the page, as on a phone or a laptop
//   ... --only=trees               or squares: one of the two, in less time
//
// NAME=HASH as for shots.mjs, with a cam; without any, the views in VIEWS. Prints the share of the picture's blocks of
// BLOCK px whose mean colour is more than SEEN and more than PLAIN levels of 255 off, and writes to OUT_DIR for each step what the viewer draws
// (NAME-BY.png) and the WORST places where the squares and the trees differ (NAME-BY-squares.png and -trees.png: as drawn above, in full detail below).
// Compare the numbers with those of another build of the same views. Trees' jumps from one frame to the next are tree-changes.mjs's.
// It draws in software unless --gpu is given, in some 10 s a step at --size=1000x700 (the default).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, serve, sleep } from './chrome.mjs';
import { options, viewport } from './options.mjs';
import { waitLoaded } from './readiness.mjs';

const VIEWS = {
  streets: 'cam=144,412,909,-165,-146,1130',   // roads with lanes and symbols, parks, playgrounds
  oldtown: 'cam=1500,330,900,900,0,350',
  suburb: 'cam=-2350,330,700,-2900,20,300',
};
const FULL = 0.05;   // px, the error target at which every square is in full detail

// In the page: how much two pictures of it (PNGs, base64) differ, and the places where they do most.
async function compare(a, b) {
  const BLOCK = 4, SEEN = 6, PLAIN = 15, TILE = 80, AROUND = 20, WORST = 6, ZOOM = 3;
  const read = async (data) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height), g = canvas.getContext('2d', { willReadFrequently: true });
    g.drawImage(image, 0, 0);
    return { canvas, pixels: g.getImageData(0, 0, image.width, image.height).data };
  };
  const [p, q] = [await read(a), await read(b)], { width, height } = p.canvas;
  const w = Math.floor(width / BLOCK), h = Math.floor(height / BLOCK), places = new Map();
  let seen = 0, plain = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const off = [0, 0, 0];
    for (let j = 0; j < BLOCK; j++) for (let i = 0; i < BLOCK; i++) {
      const at = 4 * ((y * BLOCK + j) * width + x * BLOCK + i);
      for (let c = 0; c < 3; c++) off[c] += (p.pixels[at + c] - q.pixels[at + c]) / BLOCK ** 2;
    }
    const most = Math.max(...off.map(Math.abs));
    if (most > PLAIN) plain++;
    if (most <= SEEN) continue;
    seen++;
    const place = Math.floor(y * BLOCK / TILE) * 1e4 + Math.floor(x * BLOCK / TILE);
    places.set(place, (places.get(place) ?? 0) + most);
  }
  const worst = [...places].sort((m, n) => n[1] - m[1]).slice(0, WORST), side = TILE + 2 * AROUND;
  const out = document.createElement('canvas');
  out.width = WORST * (side * ZOOM + 6);
  out.height = 2 * (side * ZOOM + 6);
  const g = out.getContext('2d');
  g.imageSmoothingEnabled = false;
  worst.forEach(([place], k) => [p, q].forEach(({ canvas }, row) => {
    const from = [place % 1e4 * TILE - AROUND, Math.floor(place / 1e4) * TILE - AROUND];
    from.forEach((v, i) => { from[i] = Math.max(0, Math.min(v, (i ? height : width) - side)); });
    g.drawImage(canvas, ...from, side, side, k * (side * ZOOM + 6), row * (side * ZOOM + 6), side * ZOOM, side * ZOOM);
  }));
  return { seen: 100 * seen / (w * h), plain: 100 * plain / (w * h), png: out.toDataURL('image/png').split(',')[1] };
}

const { files, fail, serve: site, gpu, size = '1000x700', scale = '1', by = '1,1.25,1.6,2,2.5', only } = options(
  'zoom-changes.mjs (URL | --serve=DIR) OUT_DIR [NAME=HASH ...] [--by=TIMES,…] [--size=WxH] [--scale=N] [--only=squares|trees] [--gpu]');
const url = site ? await serve(site) : files.shift(), out = files.shift();
if (!/^https?:/.test(url ?? '') || !out) fail('no address or folder');
if (only && !['squares', 'trees'].includes(only)) fail('--only is squares or trees');
const times = by.split(',').map(Number);
if (!times.every((t) => t > 0) || !(scale > 0)) fail('--by and --scale take numbers above 0');
const views = files.length ? files.map((v) => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]) : Object.entries(VIEWS);
for (const [name, hash] of views) if (!name || !/(^|&)cam=/.test(hash)) fail(`a view is NAME=HASH with a cam in it, not ${name}=${hash}`);
mkdirSync(out, { recursive: true });

const { width, height } = viewport(size), page = await launch({ width, height, gpu }), { send, evaluate, errors } = page;
await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: Number(scale), mobile: false });
const settled = async () => {
  await sleep(300);
  if (!await waitLoaded(page, 600000, 3, 300)) throw new Error('the view never came in');
};
const shot = async (squares, trees) => {
  await evaluate(`(() => { const { city } = bern3d, px = ${squares ? FULL : 'normalTarget'};
    if (city.tiles.errorTarget !== px) { city.tiles.errorTarget = px; city.tiles.dispatchEvent({ type: 'needs-update' }); }
    city.trees.setReduced(${!trees}); })()`);
  await settled();
  await evaluate('bern3d.city.water.hold(0); bern3d.invalidate(); new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(1))))');
  return (await send('Page.captureScreenshot', { format: 'png' })).data;
};
console.log('% of the picture that is off (plainly)');
console.log(`${'view'.padEnd(12)}   by  ${'squares'.padEnd(15)} trees`);
for (const [k, [name, hash]] of views.entries()) {
  const params = new URLSearchParams(hash);
  for (const [key, value] of [['time', '12:00'], ['weather', 'none'], ['transit', 'off'], ['hold', '']]) if (!params.has(key)) params.set(key, value);
  await send('Page.navigate', { url: `${new URL(`?zoom=${k}`, url)}#${decodeURIComponent(params)}` });
  await sleep(1000);
  await settled();
  // the page's buttons and texts aren't the city's
  await evaluate("window.normalTarget = bern3d.city.tiles.errorTarget; document.querySelectorAll('body > :not(canvas)').forEach((e) => { e.style.visibility = 'hidden'; })");
  const cam = params.get('cam').split(',').map(Number);
  for (const t of times) {
    await evaluate(`(() => { const { camera, controls, invalidate } = bern3d, cam = ${JSON.stringify(cam)}, at = cam.slice(3);
      camera.position.set(...at.map((v, i) => v + (cam[i] - v) * ${t})); controls.target.set(...at); controls.update(); invalidate(); })()`);
    await settled();
    // the squares as they are for the trees too, or in full detail for both
    const parts = {}, drawn = await shot(false, false);
    writeFileSync(join(out, `${name}-${t}.png`), Buffer.from(drawn, 'base64'));
    if (only !== 'trees') parts.squares = await shot(true, false);
    if (only !== 'squares') parts.trees = await shot(false, true);
    const line = [];
    for (const what of ['squares', 'trees']) {
      if (!parts[what]) { line.push('-'); continue; }
      const { seen, plain, png } = await evaluate(`(${compare})('${drawn}', '${parts[what]}')`);
      writeFileSync(join(out, `${name}-${t}-${what}.png`), Buffer.from(png, 'base64'));
      line.push(`${seen.toFixed(2)} (${plain.toFixed(2)})`);
    }
    console.log(`${name.padEnd(12)} ${String(t).padStart(4)}  ${line[0].padEnd(15)} ${line[1]}`);
  }
}
if (errors.length) console.error(`the page had errors, the first: ${errors[0]}`);
process.exit(errors.length ? 1 : 0);
