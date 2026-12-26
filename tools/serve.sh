#!/bin/sh
# `nix run` (flake.nix): build the city from the sources in $BERN3D_SOURCE, with the npm packages
# in $BERN3D_NODE_MODULES, into a folder of its own, and serve it until stopped.
set -eu
usage='usage: nix run . -- [--all] [PORT]
  --all   the whole city (some 10 minutes the first time, 5 GB of memory) instead of two squares of 1 km
  PORT    8000 if not given'
area=--area=2601-1199,2601-1200 port=8000
view='#cam=1720,70,-170,1300,-10,240&time=12:00&weather=none'
for arg; do
  case "$arg" in
    --all) area='' view='' ;;
    -h|--help) echo "$usage"; exit ;;
    ''|*[!0-9]*) echo "$usage" >&2; exit 2 ;;
    *) port=$arg ;;
  esac
done
# before the build, which takes a while
python3 -c 'import http.server, sys; http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), None)' "$port" 2>/dev/null ||
  { echo "Can't serve on port $port: give another one, as in nix run . -- 8001" >&2; exit 1; }

# Generated layers are ignored by Git, so the flake source does not contain them.
made=$PWD/tiles/made
test -f "$made/index.json" || {
  echo "Run from the checkout after downloading or making tiles/made/ (docs/development.md, Building)." >&2
  exit 1
}

# next to the tile cache, so that the site's tiles can be hard links to it
cache=${XDG_CACHE_HOME:-$HOME/.cache}/bern-3d
mkdir -p "$cache"
work=$(mktemp -d "$cache/run.XXXXXX")
trap 'chmod -R u+w "$work"; rm -rf "$work"' EXIT
trap 'exit 130' INT TERM HUP
cd "$work"
# copies, as node looks for the packages next to a module's real path; the data stays where it is
cp -R "$BERN3D_SOURCE/build" "$BERN3D_SOURCE/viewer" "$BERN3D_SOURCE/source" .
chmod -R u+w .
mkdir tiles
ln -s "$BERN3D_SOURCE"/tiles/* "$made" tiles/
ln -s "$BERN3D_NODE_MODULES" node_modules

node build/build.mjs tiles public ${area:+"$area"}
sh build/page.sh public local
echo "The city is on http://localhost:$port/$view (Ctrl-C stops it)"
python3 -m http.server -b 127.0.0.1 -d public "$port"
