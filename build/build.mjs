#!/usr/bin/env node
// The city's tiles as the viewer loads them: 3D Tiles 1.1 with glTF content, from the squares in
// tiles/ (source/), into OUT: tileset.json and one .glb a tile, each named
// by its content's hash so that it can be cached for good (glb.mjs packs them). What was in OUT is
// deleted: it has to be new, empty or an earlier build (output.mjs).
//
//   node build/build.mjs tiles OUT
//   node build/build.mjs tiles OUT --area=2601-1199,2601-1200   # only these squares of 1 km
//
// A quadtree on the LV95 grid: leaves of LEAF m with every building whole (structures and barriers
// cleaned to CLEAN), and above them squares
// twice the size up to COARSEST, each building simplified (meshoptimizer) to within SHAPE m, closer
// than the square's error in metres, small ones left out once they are within that. Larger squares hold only the bare
// ground from the land's coarse grid, under the city's squares, as a stand-in the viewer shows
// while finer ones come (it loads every square's ancestors), so that a square whose 1 km tile
// hasn't come yet is no hole. Their error stays their size, so they always give way to the finer
// ones. With the city's own content they would be several MB a tile, and from afar draw more
// triangles than the finer ones they stand for. The squares of
// PREVIEW m are a stand-in with the city's look, as a progressive picture's first pass: the
// ground's colours on a grid, the houses without their chimneys and dormers (HOUSE), what else is in their
// format simplified (SHAPE) and the bridges to within PREVIEW_ERROR,
// some 0.4 MB a square against 0.5 MB for one of 1 km, so that the city shows while those load
// (more in previewPart). With the viewer's error target of a pixel, a coarse
// square is drawn where it differs from the leaves by less than a pixel, and nearer only while its finer
// ones load. Within a tile the
// buildings follow each other, and the mesh's extras say where each starts (`egid`, `first`
// triangle), so that the viewer can leave out a building by its EGID.
//
// The tileset's frame is LV95 with z up and its origin at ORIGIN (the grid's own, in Bern); the
// glTF content is y up, as 3D Tiles has it: x east, y up (height above the sea), z south.
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { CLEAN, barrierPieces, deckNormals, readSquare, structure, structurePieces } from './buildings.mjs';
import { COARSEST, LEAF, SHAPE, cityTile, errorOf, landTile, previewTile, standInTile } from './content.mjs';
import { PAINTED, PAINT_FAR, SKIRT, checkCrossings, coverIndex, finishGround, leadsTo, paintedAreas, readGround } from './ground.mjs';
import { LAND_LEAF, OVERVIEW, OVERVIEW_ERROR, PREVIEW, PREVIEW_ERROR, readRegion } from './land.mjs';
import { WATER_KINDS, prepareWater } from './water.mjs';
import { colourDecks, prepareBridges } from './bridges.mjs';
import { GRID, ORIGIN, inSquares, squareOf } from './grid.mjs';
import { deckMarkings, deckPaintPieces, paintDecks } from './deck_paint.mjs';
import { cutFronts, cutSolids, parkTunnels, prepareTunnels, railsInTubes, transitInTubes } from './tunnels.mjs';
import { drawnTwice } from './duplicates.mjs';
import { TrackBeds, coverUnderBeds } from './beds.mjs';
import { bedsOverDecks, bedsOverGround, readRails } from './rails.mjs';
import { emptyOutput, whyNotReplace } from './output.mjs';
import { TilePool } from './pool.mjs';
import { TileCache, digestOf } from './reuse.mjs';
import { writeShadows } from './shadows.mjs';
import { writeTrees } from './trees.mjs';
import { readArcades } from './arcades.mjs';
import { balconiesOf, readBalconies } from './balconies.mjs';
import { addWindows, wallRgbOf } from './facades.mjs';
import { readSculptures, standsFor } from './sculptures.mjs';

// the largest square of the land round the city with content of its own
const LAND_COARSEST = 64000;
// --area=E-N,...: only these squares of 1 km of tiles/ (their buildings, ground, trees and the
// rest), for a quick build to develop with (docs/local-preview.md). The land round them, the
// tracks, vehicles and lamps stay whole; the land stands in for the city's other squares.
const AREA = process.argv.find((a) => a.startsWith('--area='))?.slice(7).split(',');
// --jobs=N: N worker threads make the tiles (pool.mjs), but for the previews
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const JOBS = Number(option('jobs') ?? 1);
// a square's file (E-N.bin) or name, if the build takes it
const inArea = (file) => !AREA || AREA.includes(file.replace(/\.\w+$/, ''));

// The site's data from `tilesDir` into `out`; `layers` is tiles/made/index.json. Returns how many
// tiles, triangles and bytes there are by size and layer.
async function build(tilesDir, out, cache, layers) {
  await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready]);
  // what is in the repository, and what source/make.py makes
  const index = { ...JSON.parse(readFileSync(join(tilesDir, 'index.json'), 'utf8')), ...layers };
  // every building, by the leaf its middle is in; and every triangle of the ground
  const leaves = new Map();
  const leafOf = (e, n) => {
    const key = `${Math.floor((e + ORIGIN[0] - GRID[0]) / LEAF)},${Math.floor((n + ORIGIN[1] - GRID[1]) / LEAF)}`;
    if (!leaves.has(key)) leaves.set(key, { buildings: [], ground: new Map(), water: new Map(), sculptures: [] });
    return leaves.get(key);
  };
  // a layer's squares that the build takes, as [path, name]
  const files = (layer, selected = inArea) => {
    const dir = join(tilesDir, layer);
    return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.bin') && selected(f)).sort().map((f) => [join(dir, f), f.slice(0, -4)]) : [];
  };
  // the structures of each size of square, cut into its squares: {"i,j": [piece, ...]}, the
  // leaves' cleaned to within CLEAN, the larger squares' to within SHAPE, as the buildings
  const structures = files('made/structures').flatMap(([path, name]) => readSquare(path, name, structure));
  // what a building and a structure both draw is kept where it has more detail (duplicates.mjs)
  const buildings = files('made/buildings').flatMap(([path, name]) => readSquare(path, name));
  for (const b of buildings) b.house = true;   // simplified further than the rest from afar (content.mjs)
  // the railway tracks (source/swissrails.py), for the tunnels' openings, what is under them and viewer/rails.js
  const railsFile = join(tilesDir, 'made', 'rails.bin'), rails = readRails(readFileSync(railsFile), ORIGIN);
  console.log(`rails: ${bedsOverDecks(structures, rails)} corners of decks lowered under a funicular's bed`);
  for (const s of structures) s.normals = deckNormals(s);
  const twice = drawnTwice(buildings, structures);
  console.log(`drawn twice: ${twice.worse.size} buildings left out, ${twice.cut} triangles cut out of the structures`);
  // the shelters are in the buildings' format, with EGID 0, their roofs coloured as a building's
  const shelters = files('shelters').flatMap(([path, name]) => readSquare(path, name));
  const treeObstacles = [];
  for (const b of [...buildings.filter((b) => !twice.worse.has(b)), ...shelters]) {
    leafOf(...b.middle).buildings.push(b);
    treeObstacles.push(b);
  }
  // the fountains, the street furniture (source/streetfurniture.py) and the doors
  // (source/swissdoors.py), in the buildings' format too: the fountains' rims' and columns' tops
  // stone and the water as a roof of its own colour, the furniture's and the doors' parts each
  // their colour on all their faces; a door with its building's EGID, so that it is left out with it
  const gone = new Set([...twice.worse].map((b) => b.egid).filter(Boolean));
  // the photo-scanned sculptures (sculptures.mjs), and the survey's fountain parts they stand for give way
  const sculptures = readSculptures(join(tilesDir, 'sculptures'), ORIGIN).filter((sc) => inArea(squareOf(sc.middle)));
  for (const sc of sculptures) leafOf(...sc.middle).sculptures.push(sc);
  let replaced = 0;
  for (const [path, name] of [...files('fountains'), ...files('made/furniture'), ...files('made/doors')]) {
    for (const b of readSquare(path, name)) {
      if (gone.has(b.egid)) continue;
      if (path.startsWith(join(tilesDir, 'fountains')) && standsFor(sculptures, b.middle)) replaced++;
      else leafOf(...b.middle).buildings.push(b);
    }
  }
  const barriers = [];
  for (const [path, name] of files('made/barriers', () => true)) {
    for (const barrier of readSquare(path, name)) {
      // CAD rounding and very small overlap remnants can collapse a triangle to a line.
      const { position, index: triangles } = barrier, index = [];
      for (let t = 0; t < triangles.length; t += 3) {
        const a = 3 * triangles[t], b = 3 * triangles[t + 1], c = 3 * triangles[t + 2];
        const ux = position[b] - position[a], uy = position[b + 1] - position[a + 1], uz = position[b + 2] - position[a + 2];
        const vx = position[c] - position[a], vy = position[c + 1] - position[a + 1], vz = position[c + 2] - position[a + 2];
        if (uy * vz !== uz * vy || uz * vx !== ux * vz || ux * vy !== uy * vx) index.push(a / 3, b / 3, c / 3);
      }
      for (const [square, piece] of barrierPieces({ ...barrier, index }, LEAF)) {
        const [i, j] = square.split(',').map(Number);
        const e = GRID[0] - ORIGIN[0] + (i + 0.5) * LEAF, n = GRID[1] - ORIGIN[1] + (j + 0.5) * LEAF;
        if (!inArea(squareOf([e, n]))) continue;
        piece.barrier = true;
        leafOf(e, n).buildings.push(piece);
        barriers.push(piece);
      }
    }
  }
  if (sculptures.length) console.log(`sculptures: ${sculptures.map((sc) => sc.name).join(', ')}, for ${replaced} of the survey's fountain parts`);
  const levels = new Map(), beds = new TrackBeds(rails);
  const structuresIn = (size, i, j) => {
    if (!levels.has(size)) {
      const level = new Map();
      for (const s of structures) {
        const err = size === LEAF ? CLEAN : size === PREVIEW ? PREVIEW_ERROR : size === OVERVIEW ? OVERVIEW_ERROR : SHAPE[size];
        for (const [square, piece] of structurePieces(s, err, size, beds, bridges.buried.get(s))) {
          if (!level.has(square)) level.set(square, []);
          level.get(square).push(piece);
        }
      }
      levels.set(size, level);
    }
    return levels.get(size).get(`${i},${j}`) ?? [];
  };
  // the ground, joined to bridge decks (bridges.mjs), and its water apart (water.mjs)
  const materials = [...(index.ground.materials ?? []), 'retaining_wall'];
  const grounds = files('made/ground').map(([path, name]) => {
    const ground = readGround(path, name);
    for (const triangle of index.barriers?.squares[name]?.steps ?? []) ground.surface[triangle] = materials.length - 1;
    return ground;
  });
  const painted = paintedAreas(tilesDir);
  checkCrossings(painted, grounds, index.ground.kinds);
  const bridges = prepareBridges(grounds, structures, index.ground.kinds);
  console.log(`bridges: ${bridges.segments.length} abutment segments, ${bridges.splitTris} split triangles, ${bridges.adjustedVerts} approach and ${bridges.clampedVerts} under-deck vertices adjusted`);
  console.log(`bridges: ${colourDecks(bridges.segments, leadsTo(index.ground.kinds, materials))} decks in the colour of what they lead to`);
  // the paint on their decks (deck_paint.mjs), for each size of square as well; what is drawn from PAINT_FAR on has no thin lines
  const markingsDir = join(tilesDir, 'markings');
  const decks = paintDecks(structures, deckMarkings(existsSync(markingsDir)
    ? readdirSync(markingsDir).sort().map((f) => JSON.parse(readFileSync(join(markingsDir, f), 'utf8'))) : []));
  console.log(`markings: ${decks.length} decks painted`);
  const deckPaint = new Map();
  const paintIn = (size, i, j) => {
    if (!deckPaint.has(size)) deckPaint.set(size, deckPaintPieces(decks, size === LEAF ? CLEAN : SHAPE[size], size, errorOf(size) < PAINT_FAR));
    return deckPaint.get(size).get(`${i},${j}`) ?? [];
  };
  // the leaves the structures' triangles are in are leaves of the city too
  structuresIn(LEAF, 0, 0);
  for (const key of levels.get(LEAF).keys()) {
    if (!leaves.has(key)) leaves.set(key, { buildings: [], ground: new Map(), water: new Map(), sculptures: [] });
  }
  // the tunnels' mouths: the ground cut out of them, and their portals and tubes as buildings
  const tunnelsFile = join(tilesDir, 'tunnels.json');
  let tunnels = null;
  if (existsSync(tunnelsFile)) {
    tunnels = prepareTunnels(grounds, [...JSON.parse(readFileSync(tunnelsFile, 'utf8')), ...parkTunnels(rails)], ORIGIN, structures, rails.tracks,
      JSON.parse(readFileSync(join(tilesDir, 'tunnel-outlines.json'), 'utf8')));
    const solids = cutSolids([...leaves.values()].flatMap((leaf) => leaf.buildings), tunnels);
    const fronts = cutFronts(barriers, tunnels);
    for (const b of tunnels.buildings) leafOf(...b.middle).buildings.push(b);
    console.log(`tunnels: ${tunnels.mouths.length} mouths (${tunnels.mouths.map((m) => m.name).filter(Boolean).join(', ')}), `
      + `${tunnels.fitted} lines' ends where the survey has them, ${tunnels.cut} ground and ${solids} buildings' triangles cut, and ${fronts} of walls and fences in front; no mouth at ${tunnels.skipped.length} open ends`);
    for (const why of tunnels.skipped) console.log(`  ${why}`);
  } else console.warn(`no ${tunnelsFile}: no tunnels' mouths (source/swisstunnels.py makes it)`);
  // the windows on their walls, from what the federal register says about each (facades.mjs), once the tunnels
  // have cut what they cut out of them, and their rows from the ground in front of each
  const register = new Map();
  for (const name of readdirSync(join(tilesDir, 'made', 'facades')).filter((f) => f.endsWith('.json'))) {
    const facts = JSON.parse(readFileSync(join(tilesDir, 'made', 'facades', name), 'utf8'));
    for (const [egid, entry] of Object.entries(facts.buildings)) register.set(+egid, entry);
  }
  // with the arcades, the passages and the cellars' doors (source/arcades.py)
  const arcades = readArcades(JSON.parse(readFileSync(join(tilesDir, 'arcades.json'), 'utf8')), ORIGIN);
  const balconies = JSON.parse(readFileSync(join(tilesDir, 'balconies.json'), 'utf8'));
  const windowed = addWindows(buildings.filter((b) => !twice.worse.has(b)), register,
    { grounds, kinds: index.ground.kinds, arcades, balconies: balconiesOf(balconies, ORIGIN) });
  console.log(`windows: on ${windowed.walls} walls of ${windowed.buildings} buildings; ${windowed.arcades} houses' parts of arcades and passages and `
    + `${windowed.cellars} cellars' doors built, ${windowed.lowered} ground corners lowered and ${windowed.cut} triangles cut under them`);
  // the balconies and canopies (source/balconies.py), left out with their building as the doors are, their railings in its walls' colour
  for (const b of readBalconies(balconies, ORIGIN, (b) => wallRgbOf(b, register.get(b.egid)))) {
    if (!gone.has(b.egid) && inArea(squareOf(b.middle))) leafOf(...b.middle).buildings.push(b);
  }
  // the ground kept under the tracks' beds
  console.log(`rails: ${bedsOverGround(grounds, rails)} ground corners lowered under the tracks' beds`);
  // and in the track area's colour under the beds as the page has them, also in the tunnels' mouths
  const tracks = tunnels && railsInTubes(rails, tunnels);
  const colouredBeds = tracks ? new TrackBeds(readRails(tracks.data, ORIGIN)) : beds;
  console.log(`rails: ${coverUnderBeds(grounds, colouredBeds, index.ground.kinds)} triangles of other ground cut along the tracks' beds`);
  for (const g of grounds) finishGround(g, index.ground.kinds, painted(g).crossings, materials);
  const paint = index.ground.kinds.indexOf(PAINTED);
  const inRhythm = grounds.reduce((s, g) => s + g.crossing.reduce((a, x) => a + x, 0), 0);
  const left = grounds.reduce((s, g) => s + g.cover.reduce((a, c, t) => a + (c === paint && !g.crossing[t] ? 1 : 0), 0), 0);
  console.log(`crossings: ${inRhythm} triangles painted by the shader, ${left} of paint left in the ground (cut by a square's edge, or not matched)`);
  const lines = join(tilesDir, 'water', 'lines.json');
  if (!existsSync(lines)) console.warn(`no ${lines}: the water won't flow (source/swisswater.py makes it)`);
  const ecology = join(tilesDir, 'water', 'ecomorphology.json'), weirs = join(tilesDir, 'water', 'weirs.json');
  for (const f of [ecology, weirs]) if (!existsSync(f)) console.warn(`no ${f}: the water won't fall there (source/swisswater.py makes it)`);
  const aare = prepareWater(grounds, index.ground.kinds, existsSync(lines) ? lines : null,
    existsSync(ecology) ? ecology : null, existsSync(weirs) ? weirs : null);
  console.log(`the Aare: ${aare.aareWidth.toFixed(1)} m wide on average, ${aare.aareSpeed.toFixed(2)} m/s at its mean discharge; `
    + `${aare.falls} falls of 0.2 m or more`);
  const water = new Set(WATER_KINDS.map((k) => index.ground.kinds.indexOf(k)));
  for (const g of grounds) {
    for (let t = 0; t < g.index.length / 3; t++) {
      const parts = leafOf(g.middle[2 * t], g.middle[2 * t + 1])[water.has(g.cover[t]) ? 'water' : 'ground'];
      if (!parts.has(g)) parts.set(g, []);
      parts.get(g).push(t);
    }
  }
  emptyOutput(out);
  const stats = {};
  const count = (size, layer, triangles, bytes) => {
    const s = stats[`${size} m, ${layer}`] ??= { tiles: 0, triangles: 0, bytes: 0 };
    s.tiles++;
    s.triangles += triangles;
    s.bytes += bytes;
  };
  // the land's heights (tiles/region/), for the land round the city and the city's stand-ins
  const region = readRegion(join(tilesDir, 'region'));
  // the cover at a point, for the stand-ins' colours and the trees' footing
  const cover = coverIndex(files('made/ground'));
  const citySquares = new Set(files('made/ground').map(([, name]) => name));
  const inCity = inSquares(citySquares);
  // what the land's tiles are made from, for their keys (reuse.mjs)
  const landKey = [region.step, region.box, digestOf(region.z), [...citySquares].sort()];
  const parts = (layer) => [...layer].map(([g, list]) => [digestOf(g), list]);
  // what a preview's colours are sampled from: the ground's files of its squares of 1 km and those
  // round them (coverIndex reads the files, and samples reach half a cell beyond the square)
  const groundFiles = new Map(files('made/ground').map(([path, name]) => [name, path]));
  const fileDigests = new Map();
  const coverKey = (size, i, j) => {
    const keys = [];
    const e0 = (GRID[0] + i * size) / 1000, n0 = (GRID[1] + j * size) / 1000;
    for (let e = e0 - 1; e <= e0 + size / 1000; e++) for (let n = n0 - 1; n <= n0 + size / 1000; n++) {
      const path = groundFiles.get(`${e}-${n}`);
      if (!path) continue;
      if (!fileDigests.has(path)) fileDigests.set(path, digestOf(readFileSync(path)));
      keys.push(`${e}-${n}`, fileDigests.get(path));
    }
    return keys;
  };
  const show = (node, size, content) => {
    if (!content) return;
    node.content = { uri: content.name };
    count(size, content.layer, content.triangles, content.bytes);
  };
  // with --jobs, started once a tile isn't in the cache
  let started = null;
  const pool = () => started ??= new TilePool(JOBS, { regionDir: join(tilesDir, 'region'), squares: [...citySquares] });
  // the tiles of a square of COARSEST m that aren't in the cache, to be made together, and those being made
  let missing = [];
  const making = [];
  const makeMissing = async () => {
    if (!missing.length) return;
    const batch = missing;
    missing = [];
    await pool().room();
    making.push(pool().make('city', batch.map((m) => m.inputs)).then((tiles) => tiles.forEach((made, k) => {
      const { key, node, inputs } = batch[k];
      show(node, inputs.size, cache.keep(key, made, out));
    })));
  };
  // A square of `size` m whose south-west corner is (i, j) squares of that size from GRID: its
  // tile, or null if there is nothing in it.
  const tile = async (size, i, j) => {
    let children = [], buildings, ground, water, sculptures;
    if (size === LEAF) ({ buildings, ground, water, sculptures } = leaves.get(`${i},${j}`) ?? { buildings: [], ground: new Map(), water: new Map(), sculptures: [] });
    else {
      for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const child = await tile(size / 2, 2 * i + di, 2 * j + dj);
        if (child) children.push(child);
      }
      buildings = children.flatMap((c) => c.buildings);
      sculptures = children.flatMap((c) => c.sculptures);
      ground = new Map();
      water = new Map();
      for (const c of children) {
        for (const [g, list] of c.ground) ground.set(g, [...(ground.get(g) ?? []), ...list]);
        for (const [g, list] of c.water) water.set(g, [...(water.get(g) ?? []), ...list]);
      }
    }
    const pieces = size <= COARSEST || size === PREVIEW || size === OVERVIEW ? structuresIn(size, i, j) : [];
    const paint = size <= COARSEST ? paintIn(size, i, j) : [];
    if (!buildings.length && !ground.size && !water.size && !pieces.length && !sculptures.length && !children.length) return null;
    const error = errorOf(size);
    // the content: made from what is in the square, or the stand-in from the land's heights
    const madeFrom = size <= COARSEST
      ? ['city', size, i, j, buildings.map(digestOf), parts(ground), parts(water), pieces.map(digestOf), paint.map(digestOf), sculptures.map((sc) => digestOf(sc.file))]
      : size === PREVIEW || size === OVERVIEW
        ? ['preview', size, i, j, buildings.map(digestOf), parts(water), pieces.map(digestOf), landKey, index.ground.kinds, index.ground.materials, coverKey(size, i, j)]
        : ['stand-in', size, i, j, landKey];
    const inputs = { size, buildings, ground, water, pieces, paint, sculptures };
    const toWorker = JOBS > 1 && size <= COARSEST;
    const key = toWorker && cache.key(madeFrom);
    const content = toWorker ? cache.find(key, out) : cache.tile(madeFrom, out, () => (size <= COARSEST ? cityTile(inputs)
      : size === PREVIEW || size === OVERVIEW ? previewTile({ size, i, j, buildings, water, pieces, region, cover, layer: index.ground, inCity })
        : standInTile({ size, i, j, region, inCity })));
    // the box round what is drawn here and in the squares below
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const grow = (lo, hi) => { for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], lo[k]); max[k] = Math.max(max[k], hi[k]); } };
    for (const b of [...buildings, ...pieces]) grow(b.min, b.max);
    for (const sc of sculptures) grow(sc.min, sc.max);
    for (const c of children) grow(c.min, c.max);
    if (content?.box) grow(...content.box);
    if (size === LEAF) {
      for (const [g, list] of ground) {
        for (const t of list) {
          for (let k = 0; k < 3; k++) {
            const v = g.index[3 * t + k], p = [g.position[3 * v], -g.position[3 * v + 2], g.position[3 * v + 1]];
            grow([p[0], p[1], p[2] - SKIRT], p);
          }
        }
      }
      for (const [g, list] of water) {
        for (const t of list) {
          for (let k = 0; k < 3; k++) {
            const w = g.water.get(g.tris[3 * t + k]);
            grow([w.e, w.n, w.level - w.depth], [w.e, w.n, w.h]);
          }
        }
      }
    }
    const node = {
      boundingVolume: { box: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2,
        (max[0] - min[0]) / 2, 0, 0, 0, (max[1] - min[1]) / 2, 0, 0, 0, (max[2] - min[2]) / 2] },
      geometricError: error,
      content: undefined,   // keeps its place in the file when it comes later
    };
    if (toWorker && content === undefined) missing.push({ key, node, inputs });
    else show(node, size, content);
    if (size === COARSEST) await makeMissing();
    if (children.length) node.children = children.map((c) => c.node);
    return { node, buildings, ground, water, sculptures, min, max };
  };
  // the smallest square of the grid that holds the city is its root
  const keys = [...leaves.keys()].map((k) => k.split(',').map(Number));
  let size = LEAF, lo = [Math.min(...keys.map((k) => k[0])), Math.min(...keys.map((k) => k[1]))];
  let hi = [Math.max(...keys.map((k) => k[0])), Math.max(...keys.map((k) => k[1]))];
  while (lo[0] !== hi[0] || lo[1] !== hi[1]) {
    size *= 2;
    lo = lo.map((v) => Math.floor(v / 2));
    hi = hi.map((v) => Math.floor(v / 2));
  }

  // the land round it: squares from LAND_LEAF up to LAND_COARSEST, each with its own error, the
  // smallest with every point of the data; larger squares hold nothing
  const land = async (size, i, j) => {
    const e = GRID[0] - ORIGIN[0] + i * size, n = GRID[1] - ORIGIN[1] + j * size;
    if (e >= region.box[2] || n >= region.box[3] || e + size <= region.box[0] || n + size <= region.box[1]) return null;
    const below = size > LAND_LEAF ? [[0, 0], [1, 0], [0, 1], [1, 1]].map(([di, dj]) => land(size / 2, 2 * i + di, 2 * j + dj)) : [];
    let made = null;
    if (size <= LAND_COARSEST) {
      const key = cache.key(['land', size, i, j, landKey]);
      made = cache.find(key, out);
      if (made === undefined) {
        made = cache.keep(key, JOBS > 1 ? (await pool().make('land', [{ size, e, n }]))[0] : landTile({ size, e, n, region, inCity }), out);
      }
    }
    const children = (await Promise.all(below)).filter(Boolean);
    if (!made && !children.length) return null;
    const min = [e, n, Infinity], max = [e + size, n + size, -Infinity];
    if (made) {
      min[2] = made.low;
      max[2] = made.high;
    }
    for (const c of children) {
      min[2] = Math.min(min[2], c.min);
      max[2] = Math.max(max[2], c.max);
    }
    const least = Math.max(0, ...children.map((c) => c.error)) * 1.01;
    const error = size > LAND_COARSEST ? size : Math.max(made?.error ?? 0, least);
    const node = { boundingVolume: { box: [e + size / 2, n + size / 2, (min[2] + max[2]) / 2, size / 2, 0, 0, 0, size / 2, 0, 0, 0, (max[2] - min[2]) / 2] },
      geometricError: error };
    show(node, size, made);
    if (children.length) node.children = children.map((c) => c.node);
    return { node, error, min: min[2], max: max[2] };
  };
  let lsize = LAND_LEAF, li = [0, 1].map((k) => Math.floor((region.box[k] + ORIGIN[k] - GRID[k]) / LAND_LEAF));
  let lj = [0, 1].map((k) => Math.floor((region.box[k + 2] + ORIGIN[k] - GRID[k] - 1) / LAND_LEAF));
  while (li[0] !== lj[0] || li[1] !== lj[1]) {
    lsize *= 2;
    li = li.map((v) => Math.floor(v / 2));
    lj = lj.map((v) => Math.floor(v / 2));
  }
  // the land first, as its tiles take next to nothing to send
  const [landRoot, cityRoot] = await Promise.all([land(lsize, li[0], li[1]), tile(size, lo[0], lo[1])]);
  await makeMissing();
  await Promise.all(making);
  await started?.close();
  const roots = [cityRoot.node, landRoot.node];
  // the root holds the city and the land round it, side by side
  const box = (r) => { const b = r.boundingVolume.box; return [b[0] - b[3], b[1] - b[7], b[2] - b[11], b[0] + b[3], b[1] + b[7], b[2] + b[11]]; };
  const all = roots.map(box), lo3 = [0, 1, 2].map((k) => Math.min(...all.map((b) => b[k]))), hi3 = [3, 4, 5].map((k) => Math.max(...all.map((b) => b[k])));
  const root = {
    boundingVolume: { box: [(lo3[0] + hi3[0]) / 2, (lo3[1] + hi3[1]) / 2, (lo3[2] + hi3[2]) / 2, (hi3[0] - lo3[0]) / 2, 0, 0, 0, (hi3[1] - lo3[1]) / 2, 0, 0, 0, (hi3[2] - lo3[2]) / 2] },
    geometricError: 1e6, refine: 'REPLACE', children: roots,
    transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ORIGIN[0], ORIGIN[1], 0, 1],
  };
  const extras = { ...(AREA && { area: AREA }), ...(tunnels?.parkDoors?.length && { parkDoors: tunnels.parkDoors }) };
  if (Object.keys(extras).length) root.extras = extras;
  const tileset = { asset: { version: '1.1' }, geometricError: 1e6, root };
  writeFileSync(join(out, 'tileset.json'), JSON.stringify(tileset));
  // the railway tracks and the trams, buses and trains (source/transit.py, on the tracks' rails),
  // shown in the tunnels' mouths
  const transitFile = join(tilesDir, 'made', 'transit.bin');
  if (tunnels) {
    const ways = transitInTubes(readFileSync(transitFile), tunnels, rails.head.railTop);
    writeFileSync(join(out, 'rails.bin'), tracks.data);
    writeFileSync(join(out, 'transit.bin'), ways.data);
    console.log(`in the tunnels' mouths: ${tracks.shown} points of the tracks and ${ways.shown} of the vehicles' ways shown`);
  } else {
    copyFileSync(railsFile, join(out, 'rails.bin'));
    copyFileSync(transitFile, join(out, 'transit.bin'));
  }
  copyFileSync(join(tilesDir, 'made', 'lamps.bin'), join(out, 'lamps.bin'));
  copyFileSync(join(tilesDir, 'made', 'signals.bin'), join(out, 'signals.bin'));
  // the power lines and masts (source/masts.py)
  writeFileSync(join(out, 'masts.bin.gz'), gzipSync(readFileSync(join(tilesDir, 'made', 'masts.bin')), { level: 9 }));
  // what the buildings and shelters keep the sun from; the buildings a structure stands for too
  writeShadows(out, [...buildings, ...shelters], ORIGIN);
  // the hills and mountains on the horizon (source/mountain_relief.py), as they are
  if (existsSync(join(tilesDir, 'mountain-relief.png'))) copyFileSync(join(tilesDir, 'mountain-relief.png'), join(out, 'mountain-relief.png'));
  else console.warn(`no ${join(tilesDir, 'mountain-relief.png')}: no mountains on the horizon (source/mountain_relief.py makes it)`);
  writeTrees(tilesDir, out, index, files, treeObstacles, cover, rails);
  return stats;
}

const args = process.argv.slice(2), [tilesDir, out] = args.filter((a) => !a.startsWith('--'));
const unknown = args.filter((a) => a.startsWith('--') && !/^--(no-cache|cache-only-used|area=.+|jobs=[1-9])$/.test(a));
if (!out || unknown.length) {
  if (unknown.length) console.error(`unknown: ${unknown.join(' ')}`);
  console.error('usage: build.mjs TILES_DIR OUT [--no-cache | --cache-only-used] [--area=E-N,...] [--jobs=N]\n'
    + 'OUT is replaced: it has to be new, empty or an earlier build, and outside TILES_DIR.');
  process.exit(2);
}
const refused = whyNotReplace(out, tilesDir);
if (refused) {
  console.error(`${refused}. OUT is deleted and made again: give a new or empty folder, or an earlier build.`);
  process.exit(2);
}
// A partial download must not silently turn into a city without buildings, lights or vehicles.
const madeDir = join(tilesDir, 'made');
function incomplete(file) {
  console.error(`Missing or incomplete ${file}. Download or make tiles/made/ (docs/development.md, Building).`);
  process.exit(2);
}
const manifest = join(madeDir, 'index.json');
if (!existsSync(manifest)) incomplete(manifest);
const layers = JSON.parse(readFileSync(manifest, 'utf8'));
const required = ['ground', 'buildings', 'structures', 'doors', 'furniture', 'lamps', 'signals', 'masts', 'rails', 'transit', 'facades'];
if (layers.barriers) required.push('barriers');
for (const layer of required) {
  const squares = Object.entries(layers[layer]?.squares ?? {}), ending = layer === 'facades' ? '.json' : '.bin';
  if (!squares.length) incomplete(join(madeDir, layer));
  if (!layers[layer].squares.all) {
    const dir = join(madeDir, layer);
    if (!existsSync(dir) || readdirSync(dir).filter((f) => f.endsWith(ending)).length !== squares.length) incomplete(dir);
  }
  for (const [square, info] of squares) {
    const file = square === 'all' ? join(madeDir, layer + ending) : join(madeDir, layer, square + ending);
    if (statSync(file, { throwIfNoEntry: false })?.size !== info.bytes) incomplete(file);
  }
}
if (AREA) {
  const missing = AREA.filter((name) => !/^\d{4}-\d{4}$/.test(name) || !existsSync(join(tilesDir, 'made', 'ground', `${name}.bin`)));
  if (missing.length) {
    console.error(`--area: no square ${missing.join(', ')} in ${join(tilesDir, 'made', 'ground')} (named E-N in km, as its files)`);
    process.exit(2);
  }
  console.log(`area: ${AREA.length} of the city's squares of 1 km, the land round them from its coarse heights; not a site to publish`);
}
const cache = new TileCache(args);
const stats = await build(tilesDir, out, cache, layers);
if (cache.dir) {
  console.log(`${'tiles'.padStart(30)}: ${cache.hits} from ${cache.dir}, ${cache.made} made`);
  cache.prune();
}
for (const [what, s] of Object.entries(stats).sort((a, b) => parseInt(a[0]) - parseInt(b[0]))) {
  console.log(`${what.padStart(30)}: ${String(s.tiles).padStart(4)} tiles, ${(s.triangles / 1e6).toFixed(2)}M triangles, ${(s.bytes / 2 ** 20).toFixed(1)} MB`);
}
// The tiles are published on GitHub Pages, which takes at most 1 GB a site;
// past it the deploy fails. Warn while there is still room for what comes next
// (docs/development.md, "Deployment").
const WARN_MB = 700;
const total = Object.values(stats).reduce((t, s) => t + s.bytes, 0) / 2 ** 20;
console.log(`${'all tiles'.padStart(30)}: ${total.toFixed(0)} MB, of which Pages takes 1 GB`);
if (total > WARN_MB) {
  console.error(`warning: the city's tiles are ${total.toFixed(0)} MB, over ${WARN_MB} MB: they near Pages' 1 GB `
    + 'and the deploy will fail. Make them smaller before adding more (docs/development.md, "Deployment").');
}
