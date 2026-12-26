# A small build to develop with

The whole city takes a full build: about ten minutes on four cores, some 5 GB of memory and a
site of some 480 MB ([development.md](development.md), "Building"). To work on how something
looks or behaves, a few of the city's squares of 1 km are often enough. `--area` builds only
those, into an output of its own:

```sh
# First get tiles/made/ as in development.md, "Building".
nix develop  # or npm ci outside Nix
node build/build.mjs tiles public-area --area=2601-1199,2601-1200
sh build/page.sh public-area local
python3 -m http.server -d public-area 8001
```

Then open
[`http://localhost:8001/#cam=1720,70,-170,1300,-10,240&time=12:00&weather=none`](http://localhost:8001/#cam=1720,70,-170,1300,-10,240&time=12:00&weather=none).
The notice at the top left marks a partial build. It stays visible when you pan beyond the area.
The two squares above are the east end of the old town in the bend of the Aare and the hill
across the river, in front of the start view. They have something of every layer: old-town
streets with their fountains, doors, benches and crossings, the Nydegg and Untertor bridges, the
Aare, the bear park and the rose garden, the register's trees and the scan's, and shelters. Any
squares of `tiles/made/ground/` can be given, named as its files are (`E-N`, in km of LV95); the build
stops at a name it doesn't have.

The two squares build in about a minute, in some 0.9 GB of memory, to a site of some 70 MB
(measured on four cores, without the tile cache):

| | full build | `--area`, two squares |
|---|---|---|
| time, memory | 9 to 11 min, 4.8 GB | 54 s, 0.9 GB |
| the city's tiles (250 m to 2 km) | 1795 tiles, 422 MB | 60 tiles, 18 MB |
| the land round the city (4 to 128 km) | 403 tiles, 31 MB | 387 tiles, 31 MB |
| trees | 397 000, 4.8 MB | 6 700, 0.1 MB |
| tracks, timetable, lamps, mountains, tree models | 13 MB | 13 MB |
| the buildings' shadows | 11 MB | 1 MB |
| the site with its page | 487 MB | 71 MB |

## What it leaves out

It is for looking at a change, never for publishing or measuring:

- **Only the squares given are the city.** Everywhere else the land's coarse heights stand in,
  without buildings, streets or trees. Look from inside the area, towards its middle. The start
  view looks across it at the rest of the old town, which is bare land.
- **The tracks, vehicles and lamps stay whole.** The trams, buses and trains run their whole routes,
  and outside the area they run and the lamps stand on the coarse land, above or below it. Add
  `transit=off` for pictures.
- **Tunnel mouths need the ground they are cut into.** With the two squares above there are
  none, and the build lists each open end it skips.
- **The city stops at the area's edge.** A street, bridge or river that goes on into a square not
  given ends there, against the coarse land. Give the squares on both sides to see it whole.
- **No numbers from it count.** Draw calls, downloads and frame times depend on what is in view,
  so `tools/budget.mjs` and the timings compare only full builds, as in
  [development.md](development.md). `tools/smoke.mjs` passes on the two squares above, but most of
  its spots see only the land there.
- **The tile cache is shared.** The area's tiles go into the same cache as the full build's
  (`~/.cache/bern-3d/tiles`), so a full build afterwards reuses the leaves it shares. Set
  `BERN3D_TILE_CACHE` to keep them apart, or add `--no-cache`.

Without `--area` the build is the full one, unchanged.
