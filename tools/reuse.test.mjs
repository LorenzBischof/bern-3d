// build/reuse.mjs: the tile cache takes a tile again only where its key and its code are the same,
// and makes it again where the cache's copy is missing or cut off. Each test has a cache and an
// output folder of its own in the system's temporary folder. The cache's key includes meshoptimizer.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync,
  utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { TileCache, digestOf } from '../build/reuse.mjs';

const meshopt = fileURLToPath(import.meta.resolve('meshoptimizer'));

// a cache and an output folder of their own; `cache(args)` is a new build's
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bern-3d-reuse-')), dir = join(root, 'cache');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = process.env.BERN3D_TILE_CACHE, envLimit = process.env.BERN3D_TILE_CACHE_MB;
  t.after(() => {
    if (env === undefined) delete process.env.BERN3D_TILE_CACHE; else process.env.BERN3D_TILE_CACHE = env;
    if (envLimit === undefined) delete process.env.BERN3D_TILE_CACHE_MB; else process.env.BERN3D_TILE_CACHE_MB = envLimit;
  });
  delete process.env.BERN3D_TILE_CACHE_MB;
  let builds = 0;
  const out = () => {
    const at = join(root, `out${builds++}`);
    mkdirSync(at);
    return at;
  };
  const cache = (args = [], at = dir) => {
    process.env.BERN3D_TILE_CACHE = at;
    return new TileCache(args);
  };
  const files = () => (existsSync(dir) ? readdirSync(dir).sort() : []);
  // the cache's KEY (its path without .json and .glb) that a call adds
  const added = (call) => {
    const before = new Set(files());
    call();
    const [json, ...more] = files().filter((n) => n.endsWith('.json') && !before.has(n));
    assert.ok(json && !more.length);
    return join(dir, json.slice(0, -5));
  };
  return { root, dir, out, cache, files, added };
}

const glb = (text) => ({ data: Buffer.from(text), bounds: [1, 2, 3] });
const never = () => assert.fail('made a tile the cache has');

test('a tile is taken from the cache by a later build, as the same file', (t) => {
  const f = fixture(t), first = f.out();
  let made = 0;
  const entry = f.cache().tile(['city', 64, 1, 2, digestOf({ a: 1 })], first, () => (made++, glb('tile one')));
  assert.equal(made, 1);
  assert.deepEqual(Object.keys(entry).sort(), ['bounds', 'bytes', 'name']);
  assert.equal(entry.bytes, 8);
  assert.match(entry.name, /^[0-9a-f]{16}\.glb$/);
  assert.equal(readFileSync(join(first, entry.name), 'utf8'), 'tile one');
  const [json, file] = f.files().filter((n) => n.endsWith('.json') || n.endsWith('.glb')).sort().reverse();
  assert.match(json, /^[0-9a-f]{32}\.json$/);
  assert.equal(file, json.replace('.json', '.glb'));

  const second = f.out(), cache = f.cache(), again = cache.tile(['city', 64, 1, 2, digestOf({ a: 1 })], second, never);
  assert.deepEqual(again, entry);
  assert.equal(cache.hits, 1);
  assert.equal(cache.made, 0);
  assert.equal(readFileSync(join(second, entry.name), 'utf8'), 'tile one');
  assert.equal(statSync(join(second, entry.name)).ino, statSync(join(f.dir, file)).ino);
});

test('a tile whose key differs in any part is made again', (t) => {
  const f = fixture(t), out = f.out(), key = ['preview', 64, 1, 2, [digestOf({ a: 1 })], 'x'];
  f.cache().tile(key, out, () => glb('base'));
  const changed = [
    ['city', ...key.slice(1)], ['preview', 128, ...key.slice(2)], ['preview', 64, 2, 1, ...key.slice(4)],
    [...key.slice(0, 4), [digestOf({ a: 2 })], 'x'], [...key.slice(0, 4), [digestOf({ a: 1 })], 'y'], [...key, 0],
  ];
  for (const parts of changed) {
    const cache = f.cache();
    let made = 0;
    cache.tile(parts, out, () => (made++, glb(JSON.stringify(parts))));
    assert.equal(made, 1, JSON.stringify(parts));
    assert.equal(cache.hits, 0);
  }
  assert.equal(f.cache().tile(key, out, never).bytes, 4);
});

test('a tile with no content is kept as such', (t) => {
  const f = fixture(t), out = f.out();
  assert.equal(f.cache().tile(['land', 1], out, () => null), null);
  const cache = f.cache();
  assert.equal(cache.tile(['land', 1], out, never), null);
  assert.equal(cache.hits, 1);
  assert.deepEqual(readdirSync(out), []);
});

test('a copy cut off, missing or with a broken entry is made again and replaced', (t) => {
  const f = fixture(t), key = ['city', 7];
  const at = f.added(() => f.cache().tile(key, f.out(), () => glb('the whole tile')));
  const breaks = [
    () => truncateSync(`${at}.glb`, 5),
    () => rmSync(`${at}.glb`),
    () => writeFileSync(`${at}.json`, '{"name":'),
    () => rmSync(`${at}.json`),
  ];
  for (const [i, broken] of breaks.entries()) {
    broken();
    const out = f.out(), cache = f.cache();
    let made = 0;
    const entry = cache.tile(key, out, () => (made++, glb('the whole tile')));
    assert.equal(made, 1, `break ${i}`);
    assert.equal(readFileSync(join(out, entry.name), 'utf8'), 'the whole tile');
    assert.equal(readFileSync(`${at}.glb`, 'utf8'), 'the whole tile');
    assert.deepEqual(JSON.parse(readFileSync(`${at}.json`, 'utf8')), entry);
    assert.equal(f.cache().tile(key, f.out(), never).bytes, 14);
  }
});

test('two tiles with the same content in one build share one file', (t) => {
  const f = fixture(t), out = f.out(), cache = f.cache();
  const a = cache.tile(['a'], out, () => glb('same')), b = cache.tile(['b'], out, () => glb('same'));
  assert.equal(a.name, b.name);
  assert.deepEqual(readdirSync(out), [a.name]);
  assert.equal(f.cache().tile(['b'], f.out(), never).name, a.name);
});

test('a change to a module that content.mjs imports makes every tile again, to another one none', async (t) => {
  // reuse.mjs copied beside a node_modules that leads to the same meshoptimizer
  const f = fixture(t), code = join(f.root, 'code');
  mkdirSync(join(code, 'build'), { recursive: true });
  cpSync(new URL('../build/reuse.mjs', import.meta.url), join(code, 'build', 'reuse.mjs'));
  const write = (name, text) => writeFileSync(join(code, 'build', name), text);
  write('content.mjs', "import { a } from './near.mjs';\n");
  write('near.mjs', "import {\n  b,\n} from './far.mjs';\n");
  write('far.mjs', 'export const b = 1;\n');
  symlinkSync(meshopt.slice(0, meshopt.lastIndexOf('/node_modules/') + 13), join(code, 'node_modules'));
  const load = async (n) => (await import(`${pathToFileURL(join(code, 'build', 'reuse.mjs'))}?${n}`)).TileCache;
  const cacheWith = (Cache) => {
    process.env.BERN3D_TILE_CACHE = f.dir;
    return new Cache([]);
  };
  cacheWith(await load(1)).tile(['k'], f.out(), () => glb('old code'));
  assert.equal(cacheWith(await load(2)).tile(['k'], f.out(), never).bytes, 8);
  write('other.mjs', 'export const x = 1;\n');
  assert.equal(cacheWith(await load(3)).tile(['k'], f.out(), never).bytes, 8);
  write('far.mjs', 'export const b = 2;\n');
  let made = 0;
  const cache = cacheWith(await load(4));
  cache.tile(['k'], f.out(), () => (made++, glb('new code')));
  assert.equal(made, 1);
  assert.equal(cache.hits, 0);
});

test('--no-cache, and a cache that cannot be written, make every tile', (t) => {
  const f = fixture(t), out = f.out();
  f.cache().tile(['k'], out, () => glb('cached'));
  let made = 0;
  const off = f.cache(['--no-cache']);
  assert.equal(off.tile(['k'], out, () => (made++, glb('cached'))).bytes, 6);
  assert.equal(made, 1);

  writeFileSync(join(f.root, 'file'), '');
  t.mock.method(console, 'warn', () => {});
  const unwritable = f.cache([], join(f.root, 'file', 'cache'));
  assert.equal(console.warn.mock.callCount(), 1);
  assert.match(console.warn.mock.calls[0].arguments[0], /making every tile/);
  unwritable.tile(['k'], out, () => (made++, glb('cached')));
  assert.equal(made, 2);
  unwritable.prune();
});

test('with --cache-only-used, prune keeps only the tiles this build used', (t) => {
  const f = fixture(t), out = f.out(), first = f.cache();
  first.tile(['kept'], out, () => glb('kept'));
  first.tile(['dropped'], out, () => glb('dropped'));
  first.tile(['empty'], out, () => null);
  assert.equal(f.files().length, 5);
  const second = f.cache(['--cache-only-used']);
  second.tile(['kept'], f.out(), never);
  second.tile(['empty'], f.out(), never);
  second.prune();
  assert.equal(f.files().length, 3);
  const third = f.cache();
  third.tile(['kept'], f.out(), never);
  third.tile(['empty'], f.out(), never);
  let made = 0;
  third.tile(['dropped'], f.out(), () => (made++, glb('dropped')));
  assert.equal(made, 1);
});

test('prune removes the tiles used longest ago past 1 GiB (or BERN3D_TILE_CACHE_MB), but none used within the hour', (t) => {
  // sparse files: their size counts, not their blocks
  const f = fixture(t), cache = f.cache(), out = f.out(), now = Date.now() / 1000, MiB = 2 ** 20;
  const keys = ['a', 'b', 'c', 'd', 'e'], at = {};
  for (const k of keys) at[k] = f.added(() => cache.tile([k], out, () => glb(k)));
  // used: a now, b 30 min ago (both young), c, d and e 2, 3 and 4 hours ago; 512 MiB each
  const ages = { a: 0, b: 1800, c: 7200, d: 10800, e: 14400 };
  for (const k of keys) {
    truncateSync(`${at[k]}.glb`, 512 * MiB);
    utimesSync(`${at[k]}.json`, now - ages[k], now - ages[k]);
  }
  // a hit is a use: e becomes the newest
  writeFileSync(`${at.e}.glb`, 'e');
  f.cache().tile(['e'], f.out(), never);
  truncateSync(`${at.e}.glb`, 512 * MiB);
  cache.prune();
  // e, a, b: 1.5 GiB, but all three are young; c (2 GiB > 1 GiB) and d go
  for (const k of ['a', 'b', 'e']) assert.ok(existsSync(`${at[k]}.json`) && existsSync(`${at[k]}.glb`), `${k} kept`);
  for (const k of ['c', 'd']) assert.ok(!existsSync(`${at[k]}.json`) && !existsSync(`${at[k]}.glb`), `${k} removed`);

  // BERN3D_TILE_CACHE_MB overrides the limit: with 256 MiB, an old 512 MiB tile is pruned while a smaller one stays
  const f2 = fixture(t), out2 = f2.out();
  process.env.BERN3D_TILE_CACHE_MB = '256';
  const small = f2.cache();
  const kept = f2.added(() => small.tile(['kept'], out2, () => glb('kept')));
  const dropped = f2.added(() => small.tile(['dropped'], out2, () => glb('dropped')));
  truncateSync(`${kept}.glb`, 100 * MiB);
  truncateSync(`${dropped}.glb`, 200 * MiB);
  utimesSync(`${kept}.json`, now - 7200, now - 7200);
  utimesSync(`${dropped}.json`, now - 10800, now - 10800);
  small.prune();
  assert.ok(existsSync(`${kept}.json`) && existsSync(`${kept}.glb`));
  assert.ok(!existsSync(`${dropped}.json`) && !existsSync(`${dropped}.glb`));
});

test('digestOf follows content, order and type, and refuses what it cannot take', () => {
  const d = (v) => digestOf(typeof v === 'object' && v !== null ? structuredClone(v) : v);
  assert.equal(digestOf({ a: [1, 'x'], b: new Uint8Array([1, 2]) }), d({ a: [1, 'x'], b: new Uint8Array([1, 2]) }));
  const differ = [
    [{ a: 1, b: 2 }, { b: 2, a: 1 }], [[1, 2], [2, 1]], [new Uint8Array([1, 2]), new Int8Array([1, 2])],
    [new Uint8Array([1, 2]), new Uint8Array([1, 2, 0])], [new Map([[1, 2]]), [[1, 2]]], [new Set([1]), [1]],
    [['ab', 'c'], ['a', 'bc']], [[null], [undefined]], [[1], ['1']], [[], {}], [[[]], [[], []]],
  ];
  for (const [a, b] of differ) assert.notEqual(d(a), d(b), `${String(a)} and ${String(b)}`);
  // a typed array is taken by its own bytes, not the rest of its buffer
  const big = new Uint8Array([9, 1, 2, 9]);
  assert.equal(d(new Uint8Array([1, 2])), digestOf(big.subarray(1, 3)));
  for (const bad of [[() => 1], { a: new Date(0) }, [Object.create(null)], [1n]]) assert.throws(() => digestOf(bad), /tile's key/);
});
