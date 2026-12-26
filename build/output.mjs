// The folder build.mjs writes the site into. Its contents are deleted first, so it has to be a new
// or empty folder or an earlier build, and apart from the data the build reads.
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const TILESET = 'tileset.json';
// a tile as reuse.mjs names it: all there is of a build that was stopped before its tileset
const TILE = /^[0-9a-f]{16}\.glb$/;

// The path with its symbolic links followed, those of the folders above it if it isn't there yet.
function real(path) {
  const at = resolve(path);
  if (existsSync(at)) return realpathSync(at);
  return dirname(at) === at ? at : join(real(dirname(at)), basename(at));
}

const within = (path, folder) => {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith(`..${sep}`) && resolve(folder, way) === path;
};

// Why `out` can't be replaced by a build from `tilesDir`, or null if it can.
export function whyNotReplace(out, tilesDir) {
  const to = real(out), from = real(tilesDir);
  if (within(to, from) || within(from, to)) return `${out} is, contains or lies inside ${tilesDir}, which the build reads`;
  if (!existsSync(to)) return null;
  if (!statSync(to).isDirectory()) return `${out} is not a folder`;
  const names = readdirSync(to);
  if (names.includes(TILESET) || names.every((name) => TILE.test(name))) return null;
  return `${out} has files in it and is not an earlier build (no ${TILESET})`;
}

// Empties `out`, or makes it. The tileset goes last, so that what is left by a stop halfway is
// still known as a build.
export function emptyOutput(out) {
  mkdirSync(out, { recursive: true });
  for (const name of readdirSync(out)) {
    if (name !== TILESET) rmSync(join(out, name), { recursive: true, force: true });
  }
  rmSync(join(out, TILESET), { force: true });
}
