// tools/shared: guards OUT (links, non-folders, foreign files), handles --dry-run and conflicting nix flags,
// replaces tile links on rebuild, swaps tiles/made with snapshot --use, and deletes only unreferenced store paths.
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SHARED = new URL('./shared', import.meta.url);

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bern-3d-shared-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'), bin = join(root, 'bin'), storeDir = join(root, 'store');
  const city1 = join(storeDir, '11111111111111111111111111111111-bern-city');
  const city2 = join(storeDir, '22222222222222222222222222222222-bern-city');
  const made1 = join(storeDir, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bern-made');
  const made2 = join(storeDir, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb-bern-made');
  const drv = join(storeDir, 'cccccccccccccccccccccccccccccccc-bern-city.drv');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'build'), { recursive: true });
  mkdirSync(join(repo, 'tiles', 'made'), { recursive: true });
  mkdirSync(join(repo, 'node_modules', '.bin'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  for (const d of [city1, city2, made1, made2]) mkdirSync(d, { recursive: true });
  copyFileSync(SHARED, join(repo, 'tools', 'shared'));
  chmodSync(join(repo, 'tools', 'shared'), 0o755);
  writeFileSync(join(repo, 'tiles', 'made', 'index.json'), '{}');
  writeFileSync(join(made1, 'index.json'), '{}');
  writeFileSync(join(made2, 'index.json'), '{}');
  writeFileSync(join(city1, 'tileset.json'), '{}');
  writeFileSync(join(city1, 'tile-a.glb'), 'a');
  writeFileSync(join(city2, 'tileset.json'), '{}');
  writeFileSync(join(city2, 'tile-b.glb'), 'b');
  writeFileSync(drv, 'drv');
  writeFileSync(join(root, 'next-city'), city1);
  writeFileSync(join(root, 'roots'), '');
  writeFileSync(join(root, 'referrers'), `${made1} ${drv}\n`);
  const script = (path, body) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  script(join(repo, 'node_modules', '.bin', 'esbuild'), 'exit 0');
  script(join(repo, 'build', 'page.sh'), 'printf "%s\\n" "$1:$2" >> "$1/page.log"');
  script(join(bin, 'python3'), 'echo "nothing to make"');
  script(join(bin, 'nix-store'), `
    if [ "$1" = --query ] && [ "$2" = --roots ]; then
      grep -Fx "$3" "${join(root, 'roots')}" || true
      exit 0
    fi
    if [ "$1" = --query ] && [ "$2" = --referrers ]; then
      awk -v p="$3" '$1 == p { print $2 }' "${join(root, 'referrers')}"
      exit 0
    fi
    exit 1
  `);
  script(join(bin, 'nix'), `
    printf '%s\\n' "$*" >> "${join(root, 'nix.log')}"
    if [ "$1" = store ] && [ "$2" = add ]; then echo "${made1}"; exit 0; fi
    if [ "$1" = store ] && [ "$2" = delete ]; then
      shift 2
      for p in "$@"; do
        printf '%s\\n' "$p" >> "${join(root, 'deleted.log')}"
        rm -rf "$p"
      done
      exit 0
    fi
    dry=0 out= prev= target=
    for a in "$@"; do
      [ "$a" = --dry-run ] && dry=1
      [ "$prev" = -o ] && out=$a
      case "$a" in "${storeDir}"/*) [ "$prev" != --argstr ] && [ "$prev" != made ] && target=$a ;; esac
      prev=$a
    done
    [ "$dry" = 1 ] && exit 0
    [ -z "$target" ] && target=$(cat "${join(root, 'next-city')}")
    [ -n "$out" ] && ln -sfn "$target" "$out"
  `);
  const run = (...args) => spawnSync('sh', [join(repo, 'tools', 'shared'), ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, NIX_STORE_DIR: storeDir },
  });
  const deleted = () => (existsSync(join(root, 'deleted.log'))
    ? readFileSync(join(root, 'deleted.log'), 'utf8').trim().split('\n').filter(Boolean) : []);
  return { root, repo, storeDir, city1, city2, made1, made2, drv, run, deleted };
}

test('build refuses symlinks (including with trailing slash), broken symlinks and regular files as OUT', (t) => {
  const f = fixture(t);
  const other = join(f.root, 'other-shared');
  mkdirSync(other);
  symlinkSync(f.city1, join(other, '.tiles'));
  symlinkSync(join(f.city1, 'tileset.json'), join(other, 'keep-me'));
  symlinkSync(other, join(f.repo, 'link-shared'));

  const empty = join(f.root, 'other-empty');
  mkdirSync(empty);
  symlinkSync(empty, join(f.repo, 'link-empty'));
  symlinkSync(join(f.root, 'missing'), join(f.repo, 'link-broken'));
  writeFileSync(join(f.repo, 'regular-file'), 'hi');

  for (const name of ['link-shared', 'link-shared/', 'link-empty', 'link-broken']) {
    const r = f.run('build', name);
    assert.equal(r.status, 1, name);
    assert.match(r.stderr, /is a link/);
  }
  const reg = f.run('build', 'regular-file');
  assert.equal(reg.status, 1);
  assert.match(reg.stderr, /is not a folder/);

  assert.equal(lstatSync(join(other, 'keep-me')).isSymbolicLink(), true);
  assert.equal(existsSync(join(other, 'page.log')), false);
  assert.equal(existsSync(join(empty, '.tiles')), false);
  assert.equal(existsSync(join(f.root, 'nix.log')), false);
});

test('--dry-run does not create a new OUT or mutate an existing one, and conflicting nix flags are refused', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'roots'), `${f.made1}\n`);
  const fresh = f.run('build', 'dry-new', '--dry-run');
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.equal(existsSync(join(f.repo, 'dry-new')), false);

  const built = f.run('build', 'public-shared');
  assert.equal(built.status, 0, built.stderr);
  const logBefore = readFileSync(join(f.repo, 'public-shared', 'page.log'), 'utf8');
  const dry = f.run('build', 'public-shared', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(readFileSync(join(f.repo, 'public-shared', 'page.log'), 'utf8'), logBefore);

  for (const flag of [['--no-link'], ['--no-out-link'], ['-o', 'x'], ['--out-link=x']]) {
    const r = f.run('build', 'public-shared', ...flag);
    assert.equal(r.status, 2, flag.join(' '));
    assert.match(r.stderr, /conflicts with OUT/);
  }
});

test('build replaces stale links, drops unrooted superseded paths and unrooted made copy, and respects live roots', (t) => {
  const f = fixture(t);
  // First build from real tiles/made: unrooted made1 (and its dead .drv referrer) is dropped after build
  assert.equal(f.run('build', 'public-shared').status, 0);
  const out = join(f.repo, 'public-shared');
  assert.equal(readlinkSync(join(out, 'tile-a.glb')), join(f.city1, 'tile-a.glb'));
  assert.deepEqual(f.deleted().sort(), [f.made1, f.drv].sort());

  // Re-create made1 and mark it rooted (as another worktree would); rebuild to city2 drops unrooted city1
  mkdirSync(f.made1, { recursive: true });
  writeFileSync(join(f.made1, 'index.json'), '{}');
  writeFileSync(join(f.root, 'roots'), `${f.made1}\n`);
  writeFileSync(join(f.root, 'next-city'), f.city2);
  assert.equal(f.run('build', 'public-shared').status, 0);
  assert.equal(existsSync(join(out, 'tile-a.glb')), false);
  assert.equal(readlinkSync(join(out, 'tile-b.glb')), join(f.city2, 'tile-b.glb'));
  assert.equal(existsSync(f.city1), false);
  assert.equal(existsSync(f.made1), true);
});

test('snapshot --use replaces tiles/made with the store symlink, use rejects extra args, and gc cleans dead bern-* paths', (t) => {
  const f = fixture(t);
  const badUse = f.run('use', f.made1, 'extra');
  assert.equal(badUse.status, 2);
  assert.match(badUse.stderr, /^usage:/);

  const snap = f.run('snapshot', '--use');
  assert.equal(snap.status, 0, snap.stderr);
  assert.equal(snap.stdout.trim(), f.made1);
  assert.equal(lstatSync(join(f.repo, 'tiles', 'made')).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(f.repo, 'tiles', 'made')), f.made1);
  assert.equal(existsSync(join(f.repo, 'made-snapshot')), false);

  // Switching to made2 via use drops unrooted made1
  assert.equal(f.run('use', f.made2).status, 0);
  assert.equal(readlinkSync(join(f.repo, 'tiles', 'made')), f.made2);
  assert.equal(existsSync(f.made1), false);

  // gc deletes only unrooted bern-* paths and keeps rooted ones
  writeFileSync(join(f.root, 'roots'), `${f.city2}\n${f.made2}\n`);
  const gc = f.run('gc');
  assert.equal(gc.status, 0, gc.stderr);
  assert.equal(existsSync(f.city1), false);
  assert.equal(existsSync(f.city2), true);
  assert.equal(existsSync(f.made2), true);

  const gcAgain = f.run('gc');
  assert.equal(gcAgain.status, 0);
  assert.match(gcAgain.stdout, /nothing to delete/);
});
