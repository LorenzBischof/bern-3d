// Finds trees that visibly change as the camera turns, tilts, pans or zooms: that jump to another picture,
// swap with their 3D model or come out in front of each other all at once. Pictures of the map
// can't tell, as everything in them moves with the camera. So a small wood is drawn twice on the way, as the
// viewer draws it and with every tree as its 3D model, and only what the trees do beyond their models counts.
//
//   nix develop -c node tools/tree-changes.mjs                      viewer/trees.js as it is here
//   nix develop -c node tools/tree-changes.mjs --ref=origin/main    as it is in a commit, with its models
//   ... --quick                                                     three distances
//   ... --way=pan --far=11,15                                       only these
//   ... --out=DIR                                                   pictures of the worst jump of each way: the trees before and
//                                                                   after it, and their models
//
// Prints, for each way and distance in tree heights, the greatest jump of any patch of 16 px (levels of 255), the
// jumps above JUMP, how far the trees are from their models on average, the greatest part of a tree that another covers or
// uncovers all at once, and how often more than SWAP of one; exits 1 with any swap, or a jump from CLOSE on.
// From about 200 heights on a whole tree is hardly LEAST pixels, so only the jumps count there.
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sleep } from './chrome.mjs';
import { options } from './options.mjs';

const JUMP = 6, SWAP = 0.06, LEAST = 20;   // levels, the share of a tree, and pixels of it
const CLOSE = 20;   // tree heights within which jumps are only shown: there twigs of a single view still come and go
const FAR = [11, 15, 22, 32, 50, 90, 250, 400];   // over where models hand over to impostors, and each of their simpler ways
const { files, fail, ref, out, quick, way: only, far: fars } = options('tree-changes.mjs [--ref=COMMIT] [--out=DIR] [--quick] [--way=NAME] [--far=HEIGHTS,…]');
if (files.length) fail(`not an option: ${files[0]}`);
const heights = fars?.split(',').map(Number) ?? (quick ? [11, 22, 50] : FAR);
if (!heights.every((h) => h > 0)) fail(`not tree heights: ${fars}`);
if (ref) execFileSync('git', ['cat-file', '-e', `${ref}:viewer/trees.js`]);

const versioned = (path) => (ref ? execFileSync('git', ['show', `${ref}:${path}`], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) : readFileSync(path));
function read(path) {
  if (path === '/') return readFileSync(new URL('tree-changes.html', import.meta.url));
  const [, folder, name] = path.match(/^\/(viewer|models)\/([\w.-]+)$/) ?? [];
  if (folder) return versioned(join(folder === 'models' ? 'tiles/tree-models' : 'viewer', name));
  if (/^\/three\/[\w/.-]+\.js$/.test(path) && !path.includes('..')) return readFileSync(join('node_modules', path));
  throw new Error(`no ${path}`);
}
const server = http.createServer((req, res) => {
  const path = req.url.split('?')[0];
  try {
    const data = read(path);
    res.writeHead(200, { 'content-type': path === '/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { send, evaluate, errors } = await launch({ width: 500, height: 500 });
await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
for (let i = 0; await evaluate('document.title') !== 'ready'; i++) {
  if (i > 300) throw new Error(`the page didn't start: ${errors[0] ?? 'no error'}`);
  await sleep(100);
}
if (out) mkdirSync(out, { recursive: true });
const ways = await evaluate('ways');
if (only && !ways.includes(only)) fail(`--way is one of: ${ways.join(', ')}`);
let failed = 0;
console.log(`${'way'.padEnd(16)} heights  worst jump  jumps  off  worst swap  swaps`);
for (const way of only ? [only] : ways) for (const far of heights) {
  const { worst, jumps, off, order, swaps } = await evaluate(`run('${way}', ${far}, { from: ${JUMP}, swap: ${SWAP}, least: ${LEAST}, out: ${Boolean(out)} })`);
  console.log(`${way.padEnd(16)} ${String(far).padStart(7)}  ${worst.jump.toFixed(1).padStart(10)}  ${String(jumps).padStart(5)}  ${off.toFixed(1).padStart(3)}  ${`${(100 * order).toFixed(0)}%`.padStart(10)}  ${String(swaps).padStart(5)}`);
  if (out && worst.picture) writeFileSync(join(out, `${way.replaceAll(' ', '-')}-${far}.png`), Buffer.from(worst.picture, 'base64'));
  if (swaps || (jumps && far >= CLOSE)) failed++;
}
if (errors.length) console.error(`FAIL: the page had errors\n${errors.slice(0, 5).join('\n')}`);
if (failed || !errors.length) console.log(failed ? `FAIL: trees visibly change in ${failed} of these` : 'ok');
process.exit(errors.length || failed ? 1 : 0);
