# Sharing builds between worktrees

Several worktrees on one machine, each with its own agent or branch, often need the same city. `tools/shared` keeps finished
builds and the generated layers in the Nix store, where every worktree can use them and none can change them. It needs Nix;
without it, build as in [development.md](development.md#building).

| To | Use |
|---|---|
| look at the city or change the viewer, with the tiles as others have them | `tools/shared build` |
| change `build/` or `tiles/` and look again and again | `node build/build.mjs` ([development.md](development.md#building)) |
| get `tiles/made/` from another worktree | `tools/shared snapshot` there, `tools/shared use` here |

`node build/build.mjs` takes each unchanged tile from the tile cache, also one another worktree made. The shared build can't
read that cache, so any change makes every tile again.

Never use `public/` or `tiles/made/` of another worktree, not by a link either: they change under you.

## A build

```sh
nix develop .#viewer -c tools/shared build public-shared --area=2601-1199,2601-1200   # or all of the city, without --area
python3 -m http.server -d public-shared
```

`public-shared` is yours. The tiles in it are links into the store, the page is a copy: run
`sh build/page.sh public-shared local` or esbuild's `--watch` ([development.md](development.md#building)) as you edit
`viewer/`. After a change to the data or `build/`, run `tools/shared build` again: it replaces the links, and leaves them as
they were when the build fails.

What is built is named by the content of what the build reads: `build/*.mjs`, `tiles/` with `tiles/made/`, the npm packages,
Node and the area, all as they are in your worktree, committed or not. Two worktrees that ask for the same build at once get one: the second
waits. If the first is stopped, the second makes it.

The whole city takes some 6 GB of memory while it is built, two squares some 2 GB, and as many threads as Nix's `cores` setting
allows (at most 9; add `--cores 2` for fewer). Nothing limits how many different builds run at once on a machine, so look at
`free -h` before starting a whole one.

To put a copy somewhere else, such as on a static host, follow the links and leave out `.tiles`:

```sh
mkdir copy && cp -RL public-shared/* copy/ && chmod -R u+w copy
```

## The generated layers

In the worktree that made or downloaded `tiles/made/`:

```sh
tools/shared snapshot         # prints /nix/store/…-bern-made
tools/shared snapshot --use   # same, and replaces tiles/made with the link to avoid keeping two copies
```

In another, without a `tiles/made/` of its own:

```sh
tools/shared use /nix/store/…-bern-made
```

A snapshot stays as it is. When the data changes, take another one and `use` that; the link is replaced. Each command compares the data
with the scripts in the worktree (`source/make.py --stale`, 5 s) and warns when they would make something else, as after
switching to a branch that changes `source/`. The build goes on with the data there is. Don't take a snapshot while
`source/make.py` runs.

`source/make.py` can't write to a snapshot (`Permission denied`). To make layers again, swap the link for a copy:

```sh
cp -R tiles/made/. tiles/made.new && chmod -R u+w tiles/made.new && rm tiles/made && mv tiles/made.new tiles/made
nix develop .#data -c python3 source/make.py
```

## Cleaning up

`OUT/.tiles`, `made-snapshot` and `tiles/made` (once a link) keep what they point to in the store. Delete the folder, the link or
the whole worktree and that claim is gone; other worktrees' stay. When `build`, `use` or `snapshot` replaces a link, it also deletes
the previous store path (and any unrooted `bern-made` copy added for a build) if no other worktree claims it. To reclaim orphaned
`bern-*` paths left behind by deleted folders or worktrees without wiping Nix dev shells, run:

```sh
tools/shared gc
```

Nix's next garbage collection also frees what nobody claims, some
50 MB for two squares, 350 MB for the city and 460 MB for a snapshot. Nothing breaks when a build is collected: the next
`tools/shared build` makes it again. A snapshot that was collected is taken again where the data is.

When something goes wrong:

- **`path … is not valid`, or no substituter for it**, on `use`: the snapshot was collected. Take it again.
- **Links in `OUT` lead nowhere**: its `.tiles` was deleted, and then the build collected. Delete
  `OUT`, as without `.tiles` it is taken for a folder of something else, and run `tools/shared build` again.
