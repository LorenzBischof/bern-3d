#!/bin/sh
# Add the standalone page and the individually importable modules to a built tileset.
set -eu
out=${1:?usage: sh build/page.sh OUT VERSION}
v=${2:?usage: sh build/page.sh OUT VERSION}
case "$v" in *[!a-zA-Z0-9_-]*) echo "Invalid version $v" >&2; exit 1;; esac
test -f "$out/tileset.json" || { echo "Build the tiles first with node build/build.mjs tiles $out" >&2; exit 1; }
test -x node_modules/.bin/esbuild || { echo 'Run nix develop or npm ci before building the page' >&2; exit 1; }

# Pages caches for ten minutes. An embedding viewer imports a forwarding module
# and then stays in one version's folder, with that version's data and textures.
dir="$out/$v"
mkdir -p "$dir"
cp -R viewer/textures "$dir/"
for file in viewer/*.js; do
  name=${file##*/}
  [ "$name" = main.js ] && continue
  sed "s|^const VERSION = '';|const VERSION = '?v=$v';|" "$file" > "$dir/$name"
  echo "export * from './$v/$name';" > "$out/$name"
done
grep -Fq "const VERSION = '?v=$v';" "$dir/city.js"

# Serve the standalone viewer in one request without a CDN dependency.
# Its relative imports resolve against the same versioned modules as above.
cp viewer/main.js "$dir/"
NODE_PATH="$PWD/node_modules" node_modules/.bin/esbuild "$dir/main.js" --bundle --format=esm --minify --outfile="$dir/app.js"
sed "s|import('./main.js')|import('./$v/app.js')|" viewer/index.html > "$out/index.html"
grep -Fq "./$v/app.js" "$out/index.html"
cat node_modules/three/LICENSE node_modules/3d-tiles-renderer/LICENSE \
    node_modules/meshoptimizer/LICENSE.md source/trees/LICENSE-ez-tree > "$out/licenses.txt"
