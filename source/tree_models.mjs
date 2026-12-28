// The trees' models into tiles/tree-models/: source/trees/models.html grows each kind of tree with
// EZ-Tree in headless Chrome and sends back its geometry (models.bin), its leaves' and bark's
// pictures and the impostors' views. Run again only to change the trees; the files are committed.
//
//   nix develop -c node source/tree_models.mjs
//
// $CHROME names the browser (default: chromium). It draws in software (SwiftShader), the same on
// every machine. The bark (ambientCG, CC0) and the leaves (EZ-Tree's, MIT) come from EZ-Tree's
// repository at the commit its bundle (source/trees/ez-tree.js) was made from, and are kept in
// ~/.cache/bern-3d/trees.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshoptEncoder } from 'meshoptimizer';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = join(ROOT, 'source', 'trees');
const OUT = join(ROOT, 'tiles', 'tree-models');
const CACHE = join(homedir(), '.cache', 'bern-3d', 'trees');
const COMMIT = readFileSync(join(PAGE, 'ez-tree.js'), 'utf8').match(/ez-tree at ([0-9a-f]{40})/)[1];
const MEDIA = `https://media.githubusercontent.com/media/dgreenheck/ez-tree/${COMMIT}/src/app/public/textures`;
const TIMEOUT = 30 * 60000;   // ms, for all of it: a page that crashed answers nothing
// what models.html asks for under src/
const SOURCES = {
  'Bark001_Color.jpg': 'bark/Bark001_1K-JPG/Bark001_1K-JPG_Color.jpg',
  'Bark002_Color.jpg': 'bark/Bark002_1K-JPG/Bark002_1K-JPG_Color.jpg',
  'Bark003_Color.jpg': 'bark/Bark003_1K-JPG/Bark003_1K-JPG_Color.jpg',
  'ash.png': 'leaves/ash.png',
  'oak.png': 'leaves/oak.png',
  'pine.png': 'leaves/pine.png',
};

async function source(name) {
  const path = join(CACHE, name);
  if (!existsSync(path)) {
    mkdirSync(CACHE, { recursive: true });
    const url = `${MEDIA}/${SOURCES[name]}`;
    console.error('downloading', url);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: ${r.status}`);
    writeFileSync(path, Buffer.from(await r.arrayBuffer()));
  }
  return readFileSync(path);
}

// models.bin as the page made it (a head, then each array at its offset) compressed without loss:
// each geometry's corners put in the order its triangles use them, the triangles in the order the
// GPU's vertex cache takes them best (as build.mjs does the tiles'), then each array by meshopt's
// codec, which the viewer decodes with three.js's MeshoptDecoder. Each array in the head becomes
// [offset, bytes, count, stride] in the packed data.
function compress(raw) {
  const length = new DataView(raw.buffer, raw.byteOffset).getUint32(0, true);
  const head = JSON.parse(raw.subarray(4, 4 + length).toString());
  const data = raw.subarray(4 + length);
  const array = ([at, count], Type) => new Type(data.buffer.slice(data.byteOffset + at, data.byteOffset + at + count * Type.BYTES_PER_ELEMENT));
  const parts = [];
  let offset = 0;
  const put = (typed, stride, mode) => {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength), count = bytes.length / stride;
    const packed = mode ? MeshoptEncoder.encodeGltfBuffer(bytes, count, stride, mode, 1) : bytes;
    parts.push(packed, new Uint8Array(-packed.length & 3));
    const entry = [offset, packed.length, count, stride];
    offset += packed.length + (-packed.length & 3);
    return entry;
  };
  for (const kind of head.kinds) for (const variant of kind.variants) for (const lod of variant.lods) for (const part of ['bark', 'leaves']) {
    const g = lod[part], index = array(g.index, Uint32Array);
    const [remap, vertices] = MeshoptEncoder.reorderMesh(index, true, false);
    const attribute = (entry, Type, size) => {
      const from = array(entry, Type), to = new Type(size * vertices);
      for (let v = 0; v < remap.length; v++) if (remap[v] !== 0xffffffff) to.set(from.subarray(size * v, size * v + size), size * remap[v]);
      return to;
    };
    lod[part] = {
      vertices,
      position: put(attribute(g.position, Int16Array, 4), 8, 'ATTRIBUTES'),
      normal: put(attribute(g.normal, Int8Array, 4), 4, 'ATTRIBUTES'),
      uv: put(attribute(g.uv, Float32Array, 2), 8, 'ATTRIBUTES'),
      index: vertices < 65536 ? put(Uint16Array.from(index), 2, 'TRIANGLES') : put(index, 4, 'TRIANGLES'),
    };
  }
  // the small atlases as they are: [offset, bytes]
  for (const { impostor } of head.kinds) for (const [what, entry] of Object.entries(impostor.small)) {
    impostor.small[what] = put(array(entry, Uint8Array), 1, null).slice(0, 2);
  }
  return withHead(head, parts);
}

// a uint32 length, the JSON head padded with spaces to four bytes, then the data
function withHead(head, parts) {
  const json = Buffer.from(JSON.stringify(head));
  const prefix = Buffer.alloc(4 + json.length + (-(4 + json.length) & 3), 32);
  prefix.writeUInt32LE(prefix.length - 4, 0);
  json.copy(prefix, 4);
  return Buffer.concat([prefix, ...parts]);
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.bin': 'application/octet-stream' };
mkdirSync(OUT, { recursive: true });
let finish;
const finished = new Promise((r) => { finish = r; });
const server = http.createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  const body = await new Promise((r) => { const parts = []; req.on('data', (p) => parts.push(p)); req.on('end', () => r(Buffer.concat(parts))); });
  try {
    if (req.method === 'POST' && path.startsWith('/out/')) {
      const name = basename(path);
      writeFileSync(join(OUT, name), name === 'models.bin' ? compress(body) : body);
      console.error(`${name}: ${Math.round(body.length / 1024)} KB`);
    } else if (req.method === 'POST' && path === '/shade') {
      // each kind's impostor's shade (models.html, measureShade) into models.bin's head
      const file = join(OUT, 'models.bin'), data = readFileSync(file), length = data.readUInt32LE(0);
      const head = JSON.parse(data.subarray(4, 4 + length).toString()), shade = JSON.parse(body.toString());
      for (const kind of head.kinds) kind.impostor.shade = Math.round(shade[kind.name] * 1000) / 1000;
      writeFileSync(file, withHead(head, [data.subarray(4 + length)]));
    } else if (req.method === 'POST' && path === '/log') {
      console.error(body.toString());
    } else if (req.method === 'POST' && path === '/done') {
      finish(body.toString());
    } else if (path.startsWith('/src/') && SOURCES[basename(path)]) {
      res.setHeader('content-type', TYPES[path.slice(path.lastIndexOf('.'))]);
      res.end(await source(basename(path)));
      return;
    } else if (/^\/viewer\/[\w-]+\.js$/.test(path) || path.startsWith('/models/')) {
      // the viewer's trees with the models just made, for measureShade
      const file = join(path.startsWith('/models/') ? OUT : join(ROOT, 'viewer'), basename(path));
      res.setHeader('content-type', TYPES[file.slice(file.lastIndexOf('.'))]);
      res.end(readFileSync(file));
      return;
    } else if (/^\/three\/(build|examples)\/[\w/.-]+\.js$/.test(path) && !path.includes('..')) {
      res.setHeader('content-type', TYPES['.js']);
      res.end(readFileSync(join(ROOT, 'node_modules', path)));
      return;
    } else if (path === '/' || path === '/ez-tree.js') {
      const file = path === '/' ? 'models.html' : 'ez-tree.js';
      res.setHeader('content-type', TYPES[file.slice(file.lastIndexOf('.'))]);
      res.end(readFileSync(join(PAGE, file)));
      return;
    } else {
      res.statusCode = 404;
    }
  } catch (e) {
    console.error(e);
    res.statusCode = 500;
  }
  res.end();
});
await MeshoptEncoder.ready;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const baseTmp = tmpdir().length > 40 && existsSync('/tmp') ? '/tmp' : tmpdir();
const profile = mkdtempSync(join(baseTmp, 'tree-models-'));
const chrome = spawn(process.env.CHROME ?? 'chromium', ['--headless=new', '--no-sandbox', `--user-data-dir=${profile}`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore', detached: true, env: { ...process.env, TMPDIR: baseTmp } });
const timeout = new Promise((r) => setTimeout(r, TIMEOUT, `not done after ${TIMEOUT / 60000} minutes`).unref());
const failed = await Promise.race([finished, timeout, new Promise((r) => chrome.on('exit', () => r('Chrome ended before the page was done')))]);
const ended = new Promise((r) => (chrome.exitCode !== null ? r() : chrome.on('exit', r)));
try { process.kill(-chrome.pid, 'SIGKILL'); } catch { chrome.kill('SIGKILL'); }
await ended;
server.close();
try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
if (failed) {
  console.error(failed);
  process.exit(1);
}
