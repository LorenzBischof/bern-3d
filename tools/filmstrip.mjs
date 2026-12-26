// Pictures of the city while it loads, for seeing what someone waits through: the page loaded
// anew (the browser's cache off) and a picture taken at each of the given seconds after it was
// asked for, on a throttled network if asked.
//
//   nix develop -c node tools/filmstrip.mjs URL OUT_DIR --at=2,4,8,16 --throttle=4g
//   node tools/filmstrip.mjs URL OUT_DIR --cdp=http://localhost:9222   # a phone's tab open on URL's site,
//     in the foreground (open it with `adb shell am start` first, see startup.mjs)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPage, sleep, throttle } from './chrome.mjs';
import { options, viewport } from './options.mjs';

const { files: [url, out], fail, at = '2,4,8,16', throttle: network, gpu, cdp, size } = options(
  'filmstrip.mjs URL OUT_DIR [--at=2,4,8,16] [--throttle=4g|3g] [--gpu | --cdp=URL] [--size=WxH]');
if (!/^https?:/.test(url ?? '') || !out) fail('no address or folder');
const { send, evaluate } = await openPage({ cdp, gpu, ...viewport(size) }, url);
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
if (network) await throttle(send, network);
mkdirSync(out, { recursive: true });
const began = Date.now(), target = new URL(url);
target.searchParams.set('film', began);
await send('Page.navigate', { url: target.href });
for (const s of at.split(',').map(Number)) {
  await sleep(Math.max(0, began + 1000 * s - Date.now()));
  const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
  const file = join(out, `${String(s).padStart(3, '0')}s.jpg`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  const loading = await evaluate('window.bern3d?.loading').catch(() => '?');
  console.log(`${s} s: ${file}, loading ${JSON.stringify(loading)}`);
}
process.exit(0);
