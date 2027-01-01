// Checks that the built site (docs/development.md, "Building") comes up in headless Chrome: it starts, tiles
// arrive and are shown at the start and at a few spots around the city, the trams and buses run,
// the trees, tracks, lamps, signals and masts load, the buildings throw shadows by day, the lamps are lit at night, rain and snow
// fall, a copied link opens the same view, and nothing logs an error. It doesn't wait for every tile
// of a view, only for new ones to come: that is what a broken build or viewer stops.
// The weather is answered here (rain), so an outage at Open-Meteo fails nothing.
//
//   nix develop -c node tools/smoke.mjs public           in software, as in CI
//   nix develop -c node tools/smoke.mjs public --gpu     on the GPU
import { state } from './readiness.mjs';
import { launch, serve, sleep, unlessLost } from './chrome.mjs';
import { options } from './options.mjs';

const { files: [dir], fail, gpu } = options('smoke.mjs SITE [--gpu]');
if (!dir) fail('no built site');
const TIMEOUT = gpu ? 60000 : 300000;   // ms, for one thing to happen
const END = Date.now() + 3 * TIMEOUT;   // and for all of it, so that a broken site doesn't wait for each

const url = await serve(dir);
const { send, on, evaluate: page, errors } = await launch({ width: 800, height: 500, gpu });
// a rainy day for whatever day is asked for
on('Fetch.requestPaused', ({ requestId, request }) => {
  const day = Date.parse(new URL(request.url).searchParams.get('start_date') ?? '') / 1000;
  const time = Number.isFinite(day) ? Array.from({ length: 25 }, (_, h) => day + h * 3600) : [];
  const hourly = { time, precipitation: time.map(() => 2), snowfall: time.map(() => 0),
    wind_speed_10m: time.map(() => 15), wind_direction_10m: time.map(() => 240) };
  send('Fetch.fulfillRequest', { requestId, responseCode: 200, body: Buffer.from(JSON.stringify({ hourly })).toString('base64'),
    responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }] })
    .catch(() => {});
});
await send('Fetch.enable', { patterns: [{ urlPattern: '*open-meteo.com/*' }] });
const until = async (expression, ms = TIMEOUT) => {
  for (const end = Math.min(Date.now() + ms, END); Date.now() < end; await sleep(100)) {
    if (await page(`!!(${expression})`, TIMEOUT).catch(unlessLost(false))) return true;
  }
  return false;
};

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `: ${detail}` : ''}`);
  if (!ok) failed++;
};
const stats = () => page('JSON.stringify(bern3d.city.tiles.stats)').catch((e) => e.message);

// a texture that isn't there or doesn't fit its shader leaves things out with nothing but this
const drawn = `new Promise((done) => {
  const gl = bern3d.renderer.getContext();
  while (gl.getError());
  bern3d.invalidate();
  requestAnimationFrame(() => requestAnimationFrame(() => done(gl.getError())));
})`;

// midday, when the trams and buses run, over the old town
await send('Page.navigate', { url: `${url}?unrelated=1#time=12:00&other=1` });
check('the page starts', await until('window.bern3d', 60000), errors.join('; '));
if (failed) process.exit(1);   // nothing below can work
check('tiles arrive and are shown', await until(`${state}.preview`), await stats());
check('the loading message stays up while the rest loads', await page(
  `!document.getElementById('status').hidden || (${state}.loaded && ${state}.vehicles)`));
// what the page's button copies
const copyLink = () => page(`(async () => {
  let copied;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: text => { copied = text; } } });
  const share = document.getElementById('share');
  await share.onclick();
  delete navigator.clipboard;
  return share.hidden || !share.classList.contains('copied') ? 'no link' : decodeURIComponent(copied);
})()`);
const camera = () => page('[...bern3d.camera.position.toArray(), ...bern3d.controls.target.toArray()].map(n => n.toFixed(2)).join()');
const link = await copyLink();
const [linkView, linkTime] = link.split('&date=');
check('the view link includes the camera, the date and the time shown', linkView === `${url}#cam=${await camera()}`
  && /^\d{4}-\d\d-\d\d&time=12:\d\d:\d\d$/.test(linkTime), link);
check('the timetable loads and vehicles run', await until('!bern3d.transit.loading && bern3d.transit.shown > 0'),
  await page('JSON.stringify({ loading: bern3d.transit.loading, shown: bern3d.transit.shown })').catch((e) => e.message));
check('it rains with the weather', await until("bern3d.rain.visible() && bern3d.rain.falling === 'rain'"));
// without them the page goes on with only a warning
for (const what of ['trees', 'rails', 'lamps', 'signals', 'masts']) {
  const problem = await page(`Promise.race([bern3d.city.${what}.loaded.then(() => ''),
    new Promise((done) => setTimeout(done, ${TIMEOUT}, 'still loading'))])`).catch((e) => e.message);
  check(`the ${what} load`, !problem, problem);
}
// In software, drawing the scene while the last tiles, the 24 full tree textures or the sun's shadows are made takes
// minutes: the main camera's draws are held for these waits alone.
const holdDraws = () => gpu || page(`(() => {
  const { renderer, camera } = bern3d;
  bern3d._smokeRender = renderer.render;
  renderer.render = function (scene, seen) { if (seen !== camera) bern3d._smokeRender.call(this, scene, seen); };
})()`);
const drawAgain = () => page(`(() => {
  if (bern3d._smokeRender) bern3d.renderer.render = bern3d._smokeRender;
  delete bern3d._smokeRender;
  bern3d.invalidate();
})()`);
await holdDraws();
check('the loading message is hidden once the view has loaded', await until(
  `${state}.loaded && ${state}.vehicles && document.getElementById('status').hidden`));
await drawAgain();
check('only area builds show the preview notice', await page(
  `!document.getElementById('preview').hidden === !!bern3d.city.tiles.root.extras?.area`));
check('but no shadows in the rain', await page('!bern3d.city.sunShadows.shown && !bern3d.city.treeShadows.shown'));
check('and all is drawn', await page(drawn) === 0);
const frame = await page('bern3d.renderer.info.render.frame');
check('the rain keeps drawing', await until(`bern3d.renderer.info.render.frame > ${frame + 2}`, gpu ? 5000 : 60000));

// by the Aare at the Nydegg, over the tracks and out at the Wankdorf, far enough apart that each
// needs tiles of its own: eye, then the point looked at, as cam= in docs/links.md. Tiles of
// the spot before may still be coming, so it counts those that come into view from the new one.
await page(`bern3d.city.tiles.addEventListener('tile-visibility-change', ({ visible }) => { if (visible) bern3d.cameIntoView++; })`);
const SPOTS = {
  'Nydegg': [1700, 110, 600, 1370, -20, 330],
  'tracks': [1750, 110, -1750, 1375, 0, -1640],
  'Wankdorf': [2500, 200, -3000, 1900, 0, -2400],
};
for (const [name, v] of Object.entries(SPOTS)) {
  const had = await page('bern3d.city.tiles.stats.loaded');
  await page(`new Promise((done) => {
    const { camera, controls, invalidate } = bern3d;
    bern3d.cameIntoView = 0;
    camera.position.fromArray(${JSON.stringify(v)}, 0);
    controls.target.fromArray(${JSON.stringify(v)}, 3);
    controls.update();
    invalidate();
    requestAnimationFrame(() => done());
  })`);
  // Nydegg lies inside the fully loaded start view, so its tiles may already be in cache.
  const arrived = name === 'Nydegg'
    ? `(bern3d.city.tiles.stats.loaded > ${had} && bern3d.cameIntoView > 0) || (bern3d.city.tiles.visibleTiles.size > 0 && !bern3d.city.loading)`
    : `bern3d.city.tiles.stats.loaded > ${had} && bern3d.cameIntoView > 0`;
  check(`${name}: new tiles arrive and are shown`, await until(arrived), await stats());
  check(`${name}: the loading message stays hidden`, await page("document.getElementById('status').hidden"));
}

await send('Page.navigate', { url: 'about:blank' });
await send('Page.navigate', { url: `${url}#time=12:00&weather=snow` });
check('it snows when the link says so', await until("window.bern3d?.rain.visible() && bern3d.rain.falling === 'snow'"));
await send('Page.navigate', { url: 'about:blank' });
await send('Page.navigate', { url: `${url}#time=23:00&weather=none` });
check('the street lamps are lit at night', await until('window.bern3d?.city.lamps.lit'));
check('and nothing throws a shadow', await page('!bern3d.city.sunShadows.shown && !bern3d.city.treeShadows.shown'));
// a link with every option, as the button copies it (`hold=`)
// and from high up, where no building is drawn into the close shadow maps
const view = 'cam=1700.00,900.00,600.00,1370.00,-20.00,330.00';
const rest = 'date=2026-12-25&time=12:00:00&hold=&weather=none&transit=off';
await send('Page.navigate', { url: 'about:blank' });
await send('Page.navigate', { url: `${url}#${view}&${rest}` });
check('a link opens its view', await until(`${state}.preview`) && `cam=${await camera()}` === view, await stats());
await holdDraws();
const shadows = await until('bern3d.city.sunShadows.shown');
const before = await page('bern3d.renderer.info.render.frame');
await drawAgain();
check('the buildings throw shadows in the sun', shadows && await until(`bern3d.renderer.info.render.frame > ${before}`));
check('and so do the trees', await until('bern3d.city.treeShadows.shown'));
check('without the vehicles', await page('bern3d.transit === null'));
check('all is drawn from high up', await page(drawn) === 0);
const again = await copyLink();
check('and is copied as it was', again === `${url}#${view}&${rest}`, again);
await page('(bern3d.camera.position.y = 110, bern3d.controls.update(), bern3d.invalidate())');
// their shaders are compiled for what a draw of the main camera goes into (compileClose in viewer/city.js): held before
// that, they never come
const compiling = await until("bern3d.renderer.info.programs.some((p) => p.cacheKey.includes('CLOSE_SHADOWS'))");
await holdDraws();
const near = compiling && await until('bern3d.city.sunShadows.close');
await drawAgain();
check('and from close by, with the close shadows', near && await page(drawn) === 0);
check('no errors', errors.length === 0, [...new Set(errors)].join('\n     ').slice(0, 2000));

console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
