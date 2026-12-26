// build/output.mjs: a build replaces a new or empty folder or an earlier build, even one that was
// stopped halfway, and never the data it reads or a folder with anything else in it.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { emptyOutput, whyNotReplace } from '../build/output.mjs';

// a data folder and an output folder with these files in it, in the system's temporary folder
function fixture(t, ...files) {
  const root = mkdtempSync(join(tmpdir(), 'bern-3d-output-')), tiles = join(root, 'tiles'), out = join(root, 'public');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(tiles, 'made'), { recursive: true });
  if (files.length) mkdirSync(out);
  for (const name of files) writeFileSync(join(out, name), '');
  return { root, tiles, out };
}

test('a new or an empty folder is taken', (t) => {
  const { root, tiles, out } = fixture(t);
  assert.equal(whyNotReplace(out, tiles), null);
  assert.equal(whyNotReplace(join(root, 'a/b'), tiles), null);
  assert.equal(whyNotReplace(join(root, 'tiles-out'), tiles), null);
  mkdirSync(out);
  assert.equal(whyNotReplace(out, tiles), null);
});

test('an earlier build is replaced, whole or stopped before its tileset', (t) => {
  const whole = fixture(t, 'tileset.json', 'rails.bin', 'index.html', '0123456789abcdef.glb');
  assert.equal(whyNotReplace(whole.out, whole.tiles), null);
  emptyOutput(whole.out);
  assert.deepEqual(readdirSync(whole.out), []);
  const stopped = fixture(t, '0123456789abcdef.glb', 'fedcba9876543210.glb');
  assert.equal(whyNotReplace(stopped.out, stopped.tiles), null);
});

test('a folder with anything else in it is refused', (t) => {
  for (const files of [['notes.txt'], ['0123456789abcdef.glb', 'notes.txt'], ['model.glb']]) {
    const { tiles, out } = fixture(t, ...files);
    assert.match(whyNotReplace(out, tiles), /not an earlier build/);
  }
  const { tiles, out } = fixture(t, 'file');
  assert.match(whyNotReplace(join(out, 'file'), tiles), /not a folder/);
});

test('the data the build reads is refused, through links too', (t) => {
  const { root, tiles } = fixture(t);
  writeFileSync(join(tiles, 'tileset.json'), '');
  writeFileSync(join(root, 'tileset.json'), '');
  symlinkSync(tiles, join(root, 'link'));
  for (const out of [tiles, root, join(tiles, 'made'), join(tiles, 'new'), join(root, 'link'), join(root, 'link/new')]) {
    assert.match(whyNotReplace(out, tiles) ?? 'taken', /which the build reads/, out);
  }
  assert.match(whyNotReplace(tiles, join(root, 'link')) ?? 'taken', /which the build reads/);
});
