// tools/shared: guards OUT (links, non-folders, foreign files), handles --dry-run and conflicting nix flags,
// checks argument counts, and replaces tile links on rebuild without touching unrelated files.
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync,
  symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SHARED = new URL('./shared', import.meta.url);
const MADE = '/nix/store/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bern-made';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'bern-3d-shared-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo'), bin = join(root, 'bin'), store = join(root, 'store-city');
  mkdirSync(join(repo, 'tools'), { recursive: true });
  mkdirSync(join(repo, 'build'), { recursive: true });
  mkdirSync(join(repo, 'tiles', 'made'), { recursive: true });
  mkdirSync(join(repo, 'node_modules', '.bin'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(store, { recursive: true });
  copyFileSync(SHARED, join(repo, 'tools', 'shared'));
  chmodSync(join(repo, 'tools', 'shared'), 0o755);
  writeFileSync(join(repo, 'tiles', 'made', 'index.json'), '{}');
  writeFileSync(join(store, 'tileset.json'), '{}');
  writeFileSync(join(store, 'tile-a.glb'), 'a');
  const script = (path, body) => {
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  script(join(repo, 'node_modules', '.bin', 'esbuild'), 'exit 0');
  script(join(repo, 'build', 'page.sh'), 'printf "%s\\n" "$1:$2" >> "$1/page.log"');
  script(join(bin, 'python3'), 'echo "nothing to make"');
  script(join(bin, 'nix'), `
    printf '%s\\n' "$*" >> "${join(root, 'nix.log')}"
    if [ "$1" = store ] && [ "$2" = add ]; then echo "${MADE}"; exit 0; fi
    dry=0 out= prev=
    for a in "$@"; do
      [ "$a" = --dry-run ] && dry=1
      [ "$prev" = -o ] && out=$a
      prev=$a
    done
    [ "$dry" = 1 ] && exit 0
    [ -n "$out" ] && ln -sfn "${store}" "$out"
  `);
  const run = (...args) => spawnSync('sh', [join(repo, 'tools', 'shared'), ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  return { root, repo, store, run };
}

test('build refuses symlinks (including with trailing slash), broken symlinks and regular files as OUT', (t) => {
  const f = fixture(t);
  const other = join(f.root, 'other-shared');
  mkdirSync(other);
  symlinkSync(f.store, join(other, '.tiles'));
  symlinkSync(join(f.store, 'tileset.json'), join(other, 'keep-me'));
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

test('build replaces stale tile links on rebuild and use rejects extra arguments', (t) => {
  const f = fixture(t);
  assert.equal(f.run('build', 'public-shared').status, 0);
  const out = join(f.repo, 'public-shared');
  assert.equal(readlinkSync(join(out, 'tile-a.glb')), join(f.store, 'tile-a.glb'));

  rmSync(join(f.store, 'tile-a.glb'));
  writeFileSync(join(f.store, 'tile-b.glb'), 'b');
  assert.equal(f.run('build', 'public-shared').status, 0);
  assert.equal(existsSync(join(out, 'tile-a.glb')), false);
  assert.equal(readlinkSync(join(out, 'tile-b.glb')), join(f.store, 'tile-b.glb'));

  const badUse = f.run('use', MADE, 'extra');
  assert.equal(badUse.status, 2);
  assert.match(badUse.stderr, /^usage:/);
});
