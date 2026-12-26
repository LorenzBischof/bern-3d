// What a view looks like at each stage of loading, for judging the jumps between them: the
// picture once the view is in with the error target at each of the given pixels (coarsest first),
// so that one can be laid over the next.
//
//   nix develop -c node tools/stages.mjs URL OUT_DIR --targets=1000,6,1
//
// URL as for shots.mjs (with transit=off and a fixed time, so that only the tiles change).
import { waitLoaded } from './readiness.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sleep } from './chrome.mjs';
import { options, viewport } from './options.mjs';

const { files: [url, out], fail, targets = '1000,6,1', gpu, size } = options('stages.mjs URL OUT_DIR [--targets=1000,6,1] [--gpu] [--size=WxH]');
if (!/^https?:/.test(url ?? '') || !out) fail('no address or folder');
const page = await launch({ gpu, ...viewport(size) }), { send, evaluate } = page;
mkdirSync(out, { recursive: true });
await send('Page.navigate', { url });
if (!await waitLoaded(page, 300000, 1, 500)) throw new Error('the view never came in');
for (const px of targets.split(',').map(Number)) {
  await evaluate(`(() => { const t = bern3d.city.tiles; t.errorTarget = ${px}; t.dispatchEvent({ type: 'needs-update' }); })()`);
  await sleep(1000);
  if (!await waitLoaded(page, 300000, 4, 500)) throw new Error('stage still loading at ' + px);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  const file = join(out, `${String(px).padStart(4, '0')}px.png`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${px} px: ${file}`);
}
process.exit(0);
