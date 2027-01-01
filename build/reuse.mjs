// The tiles of earlier builds, which build.mjs takes again where nothing they are made from has
// changed (docs/development.md, "Building"): after most changes nearly all
// tiles come out byte for byte the same, and making them is most of the build.
//
// A tile's content is made from what is in its square alone (its buildings, structures, ground and
// water as they are once the bridges and the water are done, or the land's heights), the square
// and the code. Its key is a digest of those and of the code (content.mjs, the modules it imports, meshoptimizer and node),
// and the cache holds KEY.glb and KEY.json (what else the build needs of it) for each.
import { createHash } from 'node:crypto';
import { copyFileSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync,
  writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// the most the cache keeps, the tiles used last first: some two builds (BERN3D_TILE_CACHE_MB overrides)
const KEEP_BYTES = 2 ** 30;
// a tile younger than this is never removed: another build may be using it
const YOUNG_MS = 3600e3;

const hash = (...data) => {
  const h = createHash('sha256');
  for (const d of data) h.update(d);
  return h.digest('hex');
};

// The digest of numbers, strings, typed arrays, arrays, Maps, Sets and plain objects of them, in
// their order, each number as a double. Not v8.serialize: it writes a number as an integer or a
// double as the engine happens to hold it, which differs from run to run. It throws on anything else (a function) rather than leave
// it out of a key.
function digest(value) {
  const h = createHash('sha256'), buf = new Float64Array(4096);
  let n = 0;
  const flush = () => { h.update(new Uint8Array(buf.buffer, 0, 8 * n)); n = 0; };
  const num = (x) => { if (n === buf.length) flush(); buf[n++] = x; };
  const text = (s) => { num(s.length); flush(); h.update(s); };
  const add = (v) => {
    if (v === undefined || v === null) num(v === null ? 1 : 0);
    else if (typeof v === 'number' || typeof v === 'boolean') { num(2); num(Number(v)); }
    else if (typeof v === 'string') { num(3); text(v); }
    else if (ArrayBuffer.isView(v)) {
      num(4); text(v.constructor.name); num(v.byteLength); flush();
      h.update(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    } else if (Array.isArray(v) || v instanceof Map || v instanceof Set) {
      num(Array.isArray(v) ? 5 : v instanceof Map ? 6 : 7); num(v.length ?? v.size);
      for (const x of v) add(x);
    } else if (Object.getPrototypeOf(v) === Object.prototype) {
      num(8); num(Object.keys(v).length);
      for (const [k, x] of Object.entries(v)) { text(k); add(x); }
    } else throw new Error(`can't take ${typeof v === 'object' ? `a ${v.constructor?.name}` : `a ${typeof v}`} into a tile's key`);
  };
  add(value);
  flush();
  return h.digest('hex');
}

// The digest of an object (a ground square, a building), once, as a square is in many tiles.
const digests = new WeakMap();
export function digestOf(v) {
  if (!digests.has(v)) digests.set(v, digest(v));
  return digests.get(v);
}

// what the tiles are made with: this module, content.mjs with those it imports, meshoptimizer and node
function codeDigest() {
  const here = dirname(fileURLToPath(import.meta.url)), meshopt = dirname(fileURLToPath(import.meta.resolve('meshoptimizer')));
  const modules = new Set(['content.mjs', 'reuse.mjs']);
  for (const f of modules) {   // goes on to those added
    for (const [, name] of readFileSync(join(here, f), 'utf8').matchAll(/\bfrom '\.\/([^']+)'/g)) modules.add(name);
  }
  const files = [
    ...[...modules].map((f) => join(here, f)),
    ...readdirSync(meshopt).filter((f) => /\.(m?js|json|wasm)$/.test(f)).map((f) => join(meshopt, f)),
  ].sort();
  return hash(process.version, ...files.flatMap((f) => [f.slice(f.lastIndexOf('/')), readFileSync(f)]));
}

export class TileCache {
  hits = 0;
  made = 0;
  used = new Set();

  // In $XDG_CACHE_HOME/bern-3d/tiles or BERN3D_TILE_CACHE; none with --no-cache, or where it can't be written.
  constructor(args) {
    if (args.includes('--no-cache')) return;
    const dir = process.env.BERN3D_TILE_CACHE || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'bern-3d', 'tiles');
    try {
      mkdirSync(dir, { recursive: true });
      const probe = join(dir, `.probe.${process.pid}`);
      writeFileSync(probe, '');
      rmSync(probe);
    } catch (e) {
      console.warn(`can't keep the tiles in ${dir} (${e.code}): making every tile`);
      return;
    }
    this.dir = dir;
    this.code = codeDigest();
    this.onlyUsed = args.includes('--cache-only-used');
    const limit = process.env.BERN3D_TILE_CACHE_MB ? Number(process.env.BERN3D_TILE_CACHE_MB) : NaN;
    this.keepBytes = Number.isFinite(limit) && limit >= 0 ? limit * 2 ** 20 : KEEP_BYTES;
  }

  // The tile whose content is made from `parts` (digests, numbers, strings, arrays of them) into
  // `out`: from the cache, or made by `make()`, which returns { data, ...what else the build needs
  // of it } or null when the tile has no content. Returns that without the data, and the tile's
  // file name as `name`; null for no content.
  tile(parts, out, make) {
    const key = this.key(parts), entry = this.find(key, out);
    return entry === undefined ? this.keep(key, make(), out) : entry;
  }

  key(parts) {
    return this.dir && digest([this.code, parts]).slice(0, 32);
  }

  // What tile() returns if the cache has it, else undefined.
  find(key, out) {
    if (!this.dir) return undefined;
    const at = join(this.dir, key);
    this.used.add(key);
    try {
      const entry = JSON.parse(readFileSync(`${at}.json`, 'utf8'));
      if (entry && statSync(`${at}.glb`).size !== entry.bytes) throw new Error('cut off');
      if (entry) place(`${at}.glb`, join(out, entry.name));
      const now = new Date();
      utimesSync(`${at}.json`, now, now);
      this.hits++;
      return entry;
    } catch {
      return undefined;   // not there, or not whole (a build stopped while writing it): made again
    }
  }

  // Puts what tile()'s `make()` gives into `out` and the cache, and returns what tile() does.
  keep(key, made, out) {
    const entry = this.write(made, out);
    if (!this.dir) return entry;
    const at = join(this.dir, key);
    rmSync(`${at}.glb`, { force: true });   // one cut off
    if (entry) place(join(out, entry.name), `${at}.glb`, true);
    writeFileSync(`${at}.json.${process.pid}`, JSON.stringify(entry));
    renameSync(`${at}.json.${process.pid}`, `${at}.json`);
    return entry;
  }

  write(made, out) {
    this.made++;
    if (!made) return null;
    const { data, ...entry } = made;
    entry.name = `${hash(data).slice(0, 16)}.glb`;
    entry.bytes = data.length;
    // a name is its content's hash: the same name twice in a build is the same file, and one there
    // may be the cache's, which nothing writes into
    try {
      writeFileSync(join(out, entry.name), data, { flag: 'wx' });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    return entry;
  }

  // Keeps the tiles used last up to KEEP_BYTES, and removes the others; with --cache-only-used (a
  // cache no other build shares: CI's) removes everything but this build's tiles.
  prune() {
    if (!this.dir) return;
    if (this.onlyUsed) {
      for (const f of readdirSync(this.dir, { withFileTypes: true })) {
        if (f.isFile() && !this.used.has(f.name.split('.')[0])) rmSync(join(this.dir, f.name), { force: true });
      }
      return;
    }
    const now = Date.now(), entries = [];
    for (const f of readdirSync(this.dir).filter((f) => f.endsWith('.json'))) {
      const at = join(this.dir, f.slice(0, -5));
      try {
        entries.push({ at, used: statSync(`${at}.json`).mtimeMs, bytes: statSync(`${at}.glb`, { throwIfNoEntry: false })?.size ?? 0 });
      } catch { /* removed meanwhile */ }
    }
    entries.sort((a, b) => b.used - a.used);
    let bytes = 0;
    for (const e of entries) {
      bytes += e.bytes;
      if (bytes > this.keepBytes && now - e.used > YOUNG_MS) {
        rmSync(`${e.at}.json`, { force: true });
        rmSync(`${e.at}.glb`, { force: true });
      }
    }
  }
}

// `from` at `to` as the same file, or a copy where a hard link can't be made. A file at `to`
// already has the same content: names are hashes of it. Into the cache (`atomic`) through a
// temporary file, so that no other build takes a copy half-written.
function place(from, to, atomic = false) {
  try {
    linkSync(from, to);
  } catch (e) {
    if (e.code === 'EEXIST') return;
    if (e.code !== 'EXDEV' && e.code !== 'EPERM') throw e;
    if (!atomic) return copyFileSync(from, to);
    copyFileSync(from, `${to}.${process.pid}`);
    renameSync(`${to}.${process.pid}`, to);
  }
}
